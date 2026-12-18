/* Koubo Studio v2 · Dual-Skill Gene Fusion Frontend (app.js) */
(() => {
  const WS_KEY = "koubo_v2_workspace_id";
  const GENE_SEL_KEY = "koubo_v2_selected_genes";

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
    baseSkills: [],
    enabledBaseSlugs: new Set(),
    genes: [],
    implantedGeneIds: [], // supports 1 or multiple stacked Skill Genes!
    multiGeneMode: false,
    geneCatFilter: "all",

    days: [],
    currentDate: "",
    digest: { day_summary: "", events: [] },
    topics: [],
    dutyFilter: "all",
    selectedTopicId: null,

    drafts: [],
    currentDraft: null,
    altHooks: [],
    isStreaming: false,

    activeRecording: null,
    trMode: "attributed",
    tpPlaying: false,
    tpRaf: null,
  };

  try {
    const savedGenes = JSON.parse(localStorage.getItem(GENE_SEL_KEY) || "[]");
    if (Array.isArray(savedGenes)) state.implantedGeneIds = savedGenes;
  } catch (_) {}

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toast(msg) {
    const box = $("#toastBox");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3500);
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

  // ================= 1. Bootstrap =================

  async function boot() {
    try {
      const data = await api("/api/bootstrap");
      state.engineStatus = data.engineStatus || {};
      state.baseSkills = data.baseSkills || [];
      state.genes = data.genes || [];
      state.days = data.days || [];
      state.drafts = data.drafts || [];

      state.enabledBaseSlugs = new Set(
        state.baseSkills.filter((b) => b.category === "locked" || b.category === "default_on").map((b) => b.slug)
      );

      // Default select first gene if none selected or stale
      const validIds = new Set(state.genes.map((g) => g.id));
      state.implantedGeneIds = state.implantedGeneIds.filter((id) => validIds.has(id));
      if (!state.implantedGeneIds.length && state.genes.length) {
        state.implantedGeneIds = [state.genes[0].id];
      }
      if (state.implantedGeneIds.length > 1) {
        state.multiGeneMode = true;
        $("#chkMultiGeneMode").checked = true;
      }

      renderEngineStatus();
      renderDayDropdown();
      renderBaseSkillsBay();
      renderGenesDeck();

      const targetDate = state.days.length ? state.days[0].date : new Date().toISOString().slice(0, 10);
      await loadDay(targetDate);
      renderDraftVersionsStrip();
      updateFusionFormulaBar();
    } catch (e) {
      toast("初始化失败：" + e.message);
    }
  }

  function renderEngineStatus() {
    const dot = $("#engineStatusPill .status-dot");
    if (state.engineStatus.hasApiKey) {
      dot.classList.add("ok");
      $("#engineStatusLabel").textContent = `算力已就绪 · ${state.engineStatus.model || "在线"}`;
    } else {
      dot.classList.remove("ok");
      $("#engineStatusLabel").textContent = "待配置 API Key（点右侧底座与模型）";
    }
  }

  function renderDayDropdown() {
    const sel = $("#daySelectDropdown");
    const today = new Date().toISOString().slice(0, 10);
    const list = state.days.length ? state.days : [{ date: today, topic_count: 0 }];
    sel.innerHTML = list
      .map((d) => `<option value="${esc(d.date)}">${esc(d.date)}（${d.topic_count || 0} 题）</option>`)
      .join("");
    if (state.currentDate) sel.value = state.currentDate;
  }

  // ================= 2. STEP 01: Daily Recording Summary & Topics =================

  async function loadDay(dateStr) {
    const data = await api(`/api/day?date=${encodeURIComponent(dateStr || "")}`);
    state.currentDate = data.date;
    state.digest = data.digest || { day_summary: "", events: [] };
    state.topics = data.topics || [];
    $("#daySelectDropdown").value = state.currentDate;

    if (!state.selectedTopicId || !state.topics.some((t) => t.id === state.selectedTopicId)) {
      state.selectedTopicId = state.topics.length ? state.topics[0].id : null;
    }

    renderStep1Digest();
    renderStep1Topics();
    updateFusionFormulaBar();
    renderDraftVersionsStrip();
  }

  function renderStep1Digest() {
    const events = state.digest.events || [];
    $("#recCountLabel").textContent = `${events.length} 份语料`;
    const sumBox = $("#daySummaryBox");
    const listBox = $("#recordingEventsList");

    if (!events.length) {
      sumBox.innerHTML = `今日尚未上传录音。点击右上角<strong>「🎙️ + 喂入今日录音 / 文字」</strong>，把录音音频或文字稿丢进来，自动总结今天干了啥并识别出选题。`;
      listBox.innerHTML = "";
      return;
    }

    sumBox.innerHTML = `<strong>今日概要：</strong>${esc(state.digest.day_summary)}`;
    listBox.innerHTML = events
      .map((ev) => {
        const spHtml = (ev.speakers || [])
          .map((s) => `<span class="sp-chip">👤 ${esc(s.label)} ${s.ratio ? `(${esc(s.ratio)})` : ""}</span>`)
          .join("");
        const bullets = (ev.bullets || []).map((b) => `<li>${esc(b)}</li>`).join("");
        return `
          <div class="rec-card">
            <div class="rec-card-top">
              <strong>${esc(ev.badge || "🎙️ 录音")}</strong>
              <span class="muted-xs">${(ev.charCount || 0).toLocaleString()} 字</span>
            </div>
            <h4 class="rec-title">${esc(ev.title)}</h4>
            ${spHtml ? `<div class="speakers-row">${spHtml}</div>` : ""}
            <ul class="rec-bullets">${bullets}</ul>
            ${
              ev.recordingId
                ? `<div style="text-align:right;"><button type="button" class="btn btn-secondary btn-sm" data-view-rec="${ev.recordingId}">📖 查看说话人原稿全文</button></div>`
                : ""
            }
          </div>`;
      })
      .join("");

    listBox.querySelectorAll("[data-view-rec]").forEach((btn) => {
      btn.addEventListener("click", () => openTranscriptReader(Number(btn.dataset.viewRec), ""));
    });
  }

  function renderStep1Topics() {
    const box = $("#topicsDeck");
    const list = state.topics.filter((t) => state.dutyFilter === "all" || t.duty === state.dutyFilter);
    if (!list.length) {
      box.innerHTML = `<div class="muted-sm" style="padding:20px;">暂无符合该分类的候选选题，可喂入新录音或点击「+ 手动直接命题」。</div>`;
      return;
    }

    box.innerHTML = list
      .map((t) => {
        const isSel = t.id === state.selectedTopicId;
        const firstQ = (t.quotes || [])[0];
        const qTxt = firstQ ? (typeof firstQ === "string" ? firstQ : firstQ.text || "") : "";
        return `
          <article class="topic-card ${isSel ? "selected" : ""}" data-tid="${t.id}">
            <div class="topic-card-head">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>${esc(t.code || `#${t.id}`)}</strong>
                <span class="duty-pill duty-${esc(t.duty)}">${esc(t.duty)}款</span>
                ${t.formula ? `<span class="muted-xs">${esc(t.formula)}</span>` : ""}
              </div>
              <span style="font-size:11.5px;font-weight:750;color:${isSel ? "var(--accent)" : "var(--ink-3)"};">
                ${isSel ? "✅ 已选中待写" : "点击选此题"}
              </span>
            </div>

            ${t.hook_3s ? `<div class="hook-callout">“${esc(t.hook_3s)}”</div>` : ""}
            <h4 class="topic-card-title">${esc(t.title)}</h4>

            <div class="topic-card-meta">
              ${t.who_resonates ? `<div><strong>对号入座：</strong>${esc(t.who_resonates)}</div>` : ""}
              ${t.takeaway ? `<div><strong>核心真事：</strong>${esc(t.takeaway)}</div>` : ""}
            </div>

            ${
              qTxt
                ? `<div class="quote-link" data-qrec="${t.recording_id || ""}" data-qstr="${esc(qTxt.slice(0, 24))}">
                     🎙️ 原话 ${esc(t.source_anchor || "")}：${esc(qTxt.length > 68 ? qTxt.slice(0, 68) + "…" : qTxt)}
                   </div>`
                : ""
            }
          </article>`;
      })
      .join("");

    box.querySelectorAll(".topic-card").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-qrec]")) return;
        state.selectedTopicId = Number(card.dataset.tid);
        const tp = getSelectedTopic();
        if (tp) $("#editorTitleInput").value = tp.title;
        renderStep1Topics();
        updateFusionFormulaBar();
        renderDraftVersionsStrip();
      });
    });

    box.querySelectorAll("[data-qrec]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const rid = Number(el.dataset.qrec);
        if (rid) openTranscriptReader(rid, el.dataset.qstr || "");
      });
    });
  }

  function getSelectedTopic() {
    return state.topics.find((t) => t.id === state.selectedTopicId) || null;
  }

  // ================= 3. STEP 02: Base Skills + Implantable Skill Genes Deck =================

  function renderBaseSkillsBay() {
    const stack = $("#baseSkillsStack");
    stack.innerHTML = state.baseSkills
      .filter((b) => b.is_enabled)
      .map((b) => {
        const locked = b.category === "locked";
        const checked = locked || state.enabledBaseSlugs.has(b.slug);
        return `
          <div class="bs-mini-card">
            <div class="bs-mini-top">
              <span>${locked ? "🔒" : "📌"} ${esc(b.name)}</span>
              <input type="checkbox" class="chk-bs" data-slug="${esc(b.slug)}" ${checked ? "checked" : ""} ${
                locked ? "disabled" : ""
              } />
            </div>
            <div class="bs-mini-desc">${esc(b.description)}</div>
          </div>`;
      })
      .join("");

    stack.querySelectorAll(".chk-bs").forEach((chk) => {
      chk.addEventListener("change", () => {
        if (chk.checked) state.enabledBaseSlugs.add(chk.dataset.slug);
        else state.enabledBaseSlugs.delete(chk.dataset.slug);
        updateFusionFormulaBar();
      });
    });
  }

  const CAT_LABELS = {
    persona: "🗣️ 人物口吻",
    cinematic: "🎬 电影/视听感",
    scene: "📦 场景带货",
    uploaded: "📁 本地上传",
  };

  function renderGenesDeck() {
    const grid = $("#geneDropArea");
    const filtered = state.genes.filter((g) => {
      if (state.geneCatFilter === "all") return true;
      if (state.geneCatFilter === "mine") return !g.is_preset;
      return g.category === state.geneCatFilter;
    });

    if (!filtered.length) {
      grid.innerHTML = `
        <div class="muted-sm" style="grid-column:1/-1;padding:24px;text-align:center;background:var(--bg);border-radius:12px;border:1px dashed var(--border-strong);">
          该分类下还没有 Skill 基因。可直接将本地的 <code>.md / .txt / SKILL.md</code> 文件拖入此区域，或点击右上角「🧪 贴样稿/写风格炼新基因」！
        </div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((g) => {
        const idx = state.implantedGeneIds.indexOf(g.id);
        const isImplanted = idx !== -1;
        const sampleCnt = (g.samples || []).length;
        return `
          <article class="gene-card ${isImplanted ? "implanted" : ""}" data-gid="${g.id}">
            <div class="gene-card-top">
              <span class="gene-cat-badge">${esc(CAT_LABELS[g.category] || "🧬 基因")}${
                !g.is_preset ? " · 本地" : ""
              }</span>
              <span class="gene-implant-state">${
                isImplanted ? (state.implantedGeneIds.length > 1 ? `⚡ 已植入 #${idx + 1}` : "⚡ 当前已植入") : "点击植入"
              }</span>
            </div>
            <div class="gene-name">${esc(g.name)}</div>
            <div class="gene-tagline">${esc(g.tagline || "自定义口吻与风格基因")}</div>
            ${
              g.tone_keywords
                ? `<div class="gene-keywords">口癖/质感：${esc(g.tone_keywords)}</div>`
                : ""
            }
            <div class="gene-card-actions">
              <span class="muted-xs">${sampleCnt ? `含 ${sampleCnt} 篇样本` : esc(g.source_filename || "规则卡带")}</span>
              <div>
                <button type="button" class="mini-action-btn" data-edit-gene="${g.id}">详情/编辑</button>
                <a class="mini-action-btn" href="/api/genes/${g.id}/export?ws=${encodeURIComponent(
                  state.wsId
                )}" target="_blank" style="text-decoration:none;">导出</a>
              </div>
            </div>
          </article>`;
      })
      .join("");

    grid.querySelectorAll(".gene-card").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-edit-gene]") || e.target.closest("a")) return;
        const gid = Number(card.dataset.gid);
        toggleImplantGene(gid);
      });
    });

    grid.querySelectorAll("[data-edit-gene]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const gene = state.genes.find((x) => x.id === Number(btn.dataset.editGene));
        if (gene) openGeneEditorModal(gene);
      });
    });
  }

  function toggleImplantGene(gid) {
    if (state.multiGeneMode) {
      const idx = state.implantedGeneIds.indexOf(gid);
      if (idx !== -1) state.implantedGeneIds.splice(idx, 1);
      else state.implantedGeneIds.push(gid);
    } else {
      state.implantedGeneIds = [gid];
    }
    localStorage.setItem(GENE_SEL_KEY, JSON.stringify(state.implantedGeneIds));
    renderGenesDeck();
    updateFusionFormulaBar();
  }

  function getImplantedGenes() {
    return state.implantedGeneIds.map((id) => state.genes.find((g) => g.id === id)).filter(Boolean);
  }

  function updateFusionFormulaBar() {
    const tp = getSelectedTopic();
    $("#formulaTopicChip").textContent = tp
      ? `🎯 ${tp.code || ""} ${tp.title.slice(0, 18)}${tp.title.length > 18 ? "…" : ""}`
      : "🎯 自由命题（或点上方选一题）";

    const baseCnt = state.baseSkills.filter(
      (b) => b.is_enabled && (b.category === "locked" || state.enabledBaseSlugs.has(b.slug))
    ).length;
    $("#formulaBaseChip").textContent = `🏛️ 原本基础 Skill ×${baseCnt}`;

    const activeGenes = getImplantedGenes();
    $("#formulaGeneChip").textContent = activeGenes.length
      ? `🧬 已植入：${activeGenes.map((g) => g.name).join(" ＋ ")}`
      : "⚪ 未植入额外基因（仅用原本基础 Skill）";
  }

  // ================= 4. Batch Upload & Distill Skill Genes =================

  async function uploadSkillFilesDirect(fileList, mode = "direct", shareGlobal = false) {
    if (!fileList || !fileList.length) return;
    const fd = new FormData();
    for (const f of fileList) fd.append("files", f);
    fd.append("uploadMode", mode);
    fd.append("shareGlobal", shareGlobal ? "true" : "false");

    try {
      toast(`正在导入 ${fileList.length} 个本地 Skill 基因文件…`);
      const res = await api("/api/genes/upload", { method: "POST", body: fd });
      state.genes = res.genes || [];
      const createdIds = (res.created || []).map((x) => x.id);
      if (createdIds.length) {
        state.implantedGeneIds = state.multiGeneMode
          ? Array.from(new Set([...state.implantedGeneIds, ...createdIds]))
          : [createdIds[0]];
        localStorage.setItem(GENE_SEL_KEY, JSON.stringify(state.implantedGeneIds));
      }
      renderGenesDeck();
      updateFusionFormulaBar();
      $("#geneModal").classList.add("hidden");
      toast(`成功导入 ${createdIds.length} 枚本地 Skill 基因并已自动植入！`);
    } catch (e) {
      toast(e.message);
    }
  }

  function openGeneModalTab(tabName) {
    $$("#geneModalTabs .seg-pill").forEach((b) => b.classList.toggle("active", b.dataset.gtab === tabName));
    $("#gTabUpload").classList.toggle("hidden", tabName !== "upload");
    $("#gTabDistill").classList.toggle("hidden", tabName !== "distill");
    $("#gTabManual").classList.toggle("hidden", tabName !== "manual");
    $("#geneModal").classList.remove("hidden");
  }

  function openGeneEditorModal(gene) {
    openGeneModalTab("manual");
    if (gene) {
      $("#geneModalTitle").textContent = `查看 / 编辑基因：${gene.name}`;
      $("#editGeneId").value = gene.id;
      $("#editGeneName").value = gene.name;
      $("#editGeneCat").value = gene.category || "persona";
      $("#editGeneTagline").value = gene.tagline || "";
      $("#editGeneKeywords").value = gene.tone_keywords || "";
      $("#editGeneTaboos").value = gene.taboo_words || "";
      $("#editGeneMd").value = gene.content_md || "";
      $("#chkEditShareGlobal").checked = Boolean(gene.is_shared);
      $("#btnExportCurrentGene").classList.remove("hidden");
      $("#btnExportCurrentGene").onclick = () => {
        window.open(`/api/genes/${gene.id}/export?ws=${encodeURIComponent(state.wsId)}`, "_blank");
      };
      $("#btnDeleteCurrentGene").classList.toggle("hidden", Boolean(gene.is_preset));
    } else {
      $("#geneModalTitle").textContent = "手写新建口吻 / 风格 Skill 基因";
      $("#editGeneId").value = "";
      $("#editGeneName").value = "";
      $("#editGeneCat").value = "persona";
      $("#editGeneTagline").value = "";
      $("#editGeneKeywords").value = "";
      $("#editGeneTaboos").value = "";
      $("#editGeneMd").value = "";
      $("#chkEditShareGlobal").checked = false;
      $("#btnExportCurrentGene").classList.add("hidden");
      $("#btnDeleteCurrentGene").classList.add("hidden");
    }
  }

  // ================= 5. STEP 03: Fusion SSE Generation, Multi-Tone Comparison & Lint =================

  async function launchFusionGeneration(isRevision) {
    if (state.isStreaming) return;
    const tp = getSelectedTopic();
    const customTitle = ($("#editorTitleInput").value || "").trim();
    if (!tp && !customTitle) {
      toast("请先在 STEP 01 点选一张选题卡，或在下方输入标题");
      return;
    }

    const prevBody = ($("#editorBody").value || "").trim();
    const revInst = ($("#reviseInput").value || "").trim();
    if (isRevision && (!prevBody || !revInst)) {
      toast("请先填写微调修改指令");
      return;
    }

    state.isStreaming = true;
    const banner = $("#streamBanner");
    banner.classList.remove("hidden");
    $("#streamBannerText").textContent = "正在启动双层 Skill 融合引擎…";
    $("#btnLaunchFusionGenerate").disabled = true;
    $("#btnReviseWithGene").disabled = true;
    $("#refineReceipt").classList.add("hidden");
    $("#brollCard").classList.add("hidden");

    if (!isRevision) {
      $("#step3Section").scrollIntoView({ behavior: "smooth", block: "start" });
    }

    const payload = {
      topicId: tp ? tp.id : null,
      title: tp ? tp.title : customTitle,
      duty: tp ? tp.duty : "流量",
      date: state.currentDate || new Date().toISOString().slice(0, 10),
      geneIds: state.implantedGeneIds,
      enabledBaseSlugs: Array.from(state.enabledBaseSlugs),
      userNote: ($("#fusionExtraNote").value || "").trim(),
      autoRefine: $("#chkAutoRefine").checked,
      revisePreviousText: isRevision ? prevBody : "",
      reviseInstruction: isRevision ? revInst : "",
    };

    try {
      const resp = await fetch("/api/drafts/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Workspace-Id": state.wsId,
        },
        body: JSON.stringify(payload),
      });
      if (!resp.ok || !resp.body) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || `生成失败 (${resp.status})`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";
      let rawStream = "";
      $("#editorBody").value = "";

      const activeGenes = getImplantedGenes();
      $("#activeDraftGeneTag").textContent = `🧬 ${
        activeGenes.length ? activeGenes.map((g) => g.name).join(" + ") : "原本基础 Skill"
      }`;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split("\n\n");
        buf = frames.pop() || "";

        for (const frame of frames) {
          let ev = "message";
          let dStr = "";
          for (const ln of frame.split("\n")) {
            if (ln.startsWith("event:")) ev = ln.slice(6).trim();
            else if (ln.startsWith("data:")) dStr += ln.slice(5).trim();
          }
          if (!dStr) continue;
          const obj = JSON.parse(dStr);
          if (ev === "stage") {
            $("#streamBannerText").textContent = obj.message;
          } else if (ev === "delta") {
            rawStream += obj.text || "";
            const idx = rawStream.indexOf("[口播正文]");
            const vis = idx !== -1 ? rawStream.slice(idx + 6).trimStart() : rawStream;
            $("#editorBody").value = vis;
            updateStats(vis);
          } else if (ev === "done") {
            if (isRevision) $("#reviseInput").value = "";
            state.drafts.unshift(obj.draft);
            loadDraftToStage(obj.draft);
            renderDraftVersionsStrip();
            toast(`生成完成（口吻基因：${obj.draft.gene_label}）！`);
          } else if (ev === "error") {
            throw new Error(obj.error || "生成出错");
          }
        }
      }
    } catch (e) {
      toast(e.message);
    } finally {
      state.isStreaming = false;
      banner.classList.add("hidden");
      $("#btnLaunchFusionGenerate").disabled = false;
      $("#btnReviseWithGene").disabled = false;
    }
  }

  function renderDraftVersionsStrip() {
    const strip = $("#draftVersionsStrip");
    const tp = getSelectedTopic();
    const relevant = tp ? state.drafts.filter((d) => d.topic_id === tp.id) : state.drafts.slice(0, 12);

    if (!relevant.length) {
      strip.innerHTML = `<span class="muted-xs">当前选题尚无成稿版本 —— 在上方选一种口吻/电影感基因点生成，可连续换不同基因生成多版在此横向对比！</span>`;
      return;
    }

    strip.innerHTML =
      `<span class="muted-xs" style="font-weight:700;">多口吻成稿对比：</span>` +
      relevant
        .map(
          (d) => `
          <button type="button" class="ver-pill ${state.currentDraft?.id === d.id ? "active" : ""}" data-did="${d.id}">
            v${d.version} · 🧬 ${esc(d.gene_label || "基础Skill")}（${d.char_count}字）
          </button>`
        )
        .join("");

    strip.querySelectorAll(".ver-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dr = state.drafts.find((x) => x.id === Number(btn.dataset.did));
        if (dr) {
          loadDraftToStage(dr);
          renderDraftVersionsStrip();
        }
      });
    });
  }

  function loadDraftToStage(dr) {
    state.currentDraft = dr;
    state.altHooks = dr.alt_hooks || [];
    $("#activeDraftGeneTag").textContent = `🧬 v${dr.version} · ${dr.gene_label || "原本基础 Skill"}`;
    $("#editorTitleInput").value = dr.title || "";
    $("#editorBody").value = dr.body_text || "";
    updateStats(dr.body_text || "");
    renderAltHooks();

    renderLint({
      hard: dr.lint_hard || [],
      warn: dr.lint_warn || [],
      hardCount: (dr.lint_hard || []).length,
      warnCount: (dr.lint_warn || []).length,
      score: Math.max(0, 100 - (dr.lint_hard || []).length * 18 - (dr.lint_warn || []).length * 4),
    });

    const rec = $("#refineReceipt");
    if (dr.auto_refined && dr.refine_log) {
      rec.textContent = `✨ ${dr.refine_log}`;
      rec.classList.remove("hidden");
    } else {
      rec.classList.add("hidden");
    }

    if (dr.broll_pack_md) {
      $("#brollPre").textContent = dr.broll_pack_md;
      $("#brollCard").classList.remove("hidden");
    } else {
      $("#brollCard").classList.add("hidden");
    }
  }

  function renderAltHooks() {
    const box = $("#altHooksBox");
    if (!state.altHooks.length) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    box.innerHTML = state.altHooks
      .map(
        (h, i) => `
        <div class="alt-hook-row">
          <span><strong>备选 3 秒钩子 ${i + 1}：</strong>${esc(h)}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-use-hook="${i}">换入首句</button>
        </div>`
      )
      .join("");

    box.querySelectorAll("[data-use-hook]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const h = state.altHooks[Number(btn.dataset.useHook)];
        const cur = $("#editorBody").value.trim();
        const punc = /[。！？!?]$/.test(h) ? h : `${h}。`;
        $("#editorBody").value = cur ? cur.replace(/^[^。！？\n]+[。！？]?/, punc) : punc;
        triggerLiveLint();
        toast("已替换第一句开头");
      });
    });
  }

  function updateStats(txt) {
    const chars = (txt || "").replace(/\s+/g, "").length;
    const sec = chars ? Math.max(5, Math.round(chars / 4.3)) : 0;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    $("#statCharCount").textContent = `${chars} 字`;
    $("#statDuration").textContent = m > 0 ? `≈ ${m}分${s}秒` : `≈ ${sec} 秒`;
  }

  let lintDebounce = null;
  function triggerLiveLint() {
    const txt = $("#editorBody").value || "";
    updateStats(txt);
    clearTimeout(lintDebounce);
    lintDebounce = setTimeout(async () => {
      if (!txt.trim()) {
        renderLint({ hard: [], warn: [], hardCount: 0, warnCount: 0, score: 100 });
        return;
      }
      try {
        const res = await api("/api/lint", {
          method: "POST",
          json: { text: txt, geneIds: state.implantedGeneIds },
        });
        renderLint(res.lint);
      } catch (_) {}
    }, 240);
  }

  function renderLint(lint) {
    $("#lintHardNum").textContent = lint.hardCount || 0;
    $("#lintWarnNum").textContent = lint.warnCount || 0;
    const pill = $("#lintScorePill");
    pill.textContent = lint.hardCount === 0 ? `${lint.score} 分 · 绿灯` : `${lint.score} 分 · 有硬伤`;
    pill.className = `lint-pill ${lint.hardCount > 0 ? "bad" : lint.warnCount > 2 ? "warn" : "ok"}`;

    const all = [
      ...(lint.hard || []).map((x) => Object.assign({}, x, { lv: "hard" })),
      ...(lint.warn || []).map((x) => Object.assign({}, x, { lv: "warn" })),
    ];
    const box = $("#lintHitsContainer");
    if (!all.length) {
      box.innerHTML = `<div class="muted-sm" style="color:var(--up);font-weight:650;">✅ 零 AI 腔硬伤，完全符合活人口播标准！</div>`;
      return;
    }
    box.innerHTML = all
      .map(
        (x) => `
        <div class="lint-item ${x.lv}">
          <strong>${x.lv === "hard" ? "【硬伤】" : "【提醒】"}${esc(x.rule)}</strong>
          <div class="muted-xs">${esc(x.snippet || x.match)}</div>
        </div>`
      )
      .join("");
  }

  // ================= 6. Transcript Modal & Teleprompter =================

  async function openTranscriptReader(recId, quoteKw) {
    try {
      const data = await api(`/api/recordings/${recId}`);
      state.activeRecording = data.recording;
      state.trMode = state.activeRecording.attributed_transcript ? "attributed" : "raw";
      $("#trTitle").textContent = state.activeRecording.title;
      $("#trMetaBadge").textContent = `${state.activeRecording.date} · ${(
        state.activeRecording.char_count || 0
      ).toLocaleString()} 字`;
      $("#trSpeakersRow").innerHTML = (state.activeRecording.speakers || [])
        .map((s) => `<span class="sp-chip">👤 ${esc(s.label)} · ${esc(s.role || "")}</span>`)
        .join("");
      $("#trSearch").value = (quoteKw || "").replace(/^\[[^\]]+\]\s*/, "").slice(0, 14);
      renderTranscriptText();
      $("#transcriptModal").classList.remove("hidden");
    } catch (e) {
      toast(e.message);
    }
  }

  function renderTranscriptText() {
    if (!state.activeRecording) return;
    $$("#trModePills .seg-pill").forEach((b) => b.classList.toggle("active", b.dataset.tmode === state.trMode));
    const txt =
      state.trMode === "attributed" && state.activeRecording.attributed_transcript
        ? state.activeRecording.attributed_transcript
        : state.activeRecording.raw_transcript || "";
    const kw = ($("#trSearch").value || "").trim();
    const reader = $("#trReader");
    if (kw.length >= 2) {
      const safe = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      reader.innerHTML = esc(txt).replace(new RegExp(safe, "gi"), (m) => `<mark>${m}</mark>`);
      reader.querySelector("mark")?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      reader.textContent = txt;
    }
  }

  function openSettingsModal() {
    const st = state.engineStatus;
    $("#setProvider").value = st.provider || "openai_compat";
    $("#setBaseUrl").value = st.baseUrl || "";
    $("#setModel").value = st.model || "";
    $("#setApiKey").value = "";
    $("#setKeyMaskedHint").textContent = st.hasApiKey ? `已存密钥：${st.apiKeyMasked}` : "尚未配置密钥";
    $("#setAsrMode").value = st.asrMode || "auto";
    $("#setAsrModel").value = st.asrModel || "whisper-1";

    renderSettingsBaseSkills();
    $("#settingsModal").classList.remove("hidden");
  }

  function renderSettingsBaseSkills() {
    $("#settingsBaseSkillsList").innerHTML = state.baseSkills
      .map(
        (b) => `
        <div class="bs-mini-card" style="display:flex;justify-content:space-between;align-items:center;">
          <div>
            <strong>${b.category === "locked" ? "🔒" : "📌"} ${esc(b.name)}</strong>
            <div class="muted-xs">${esc(b.description)}</div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-bs-edit="${b.id}">编辑</button>
        </div>`
      )
      .join("");

    $$("[data-bs-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const b = state.baseSkills.find((x) => x.id === Number(btn.dataset.bsEdit));
        if (!b) return;
        $("#bsEditId").value = b.id;
        $("#bsEditName").value = b.name;
        $("#bsEditCat").value = b.category;
        $("#bsEditDesc").value = b.description;
        $("#bsEditMd").value = b.content_md;
        $("#baseSkillEditForm").classList.remove("hidden");
      });
    });
  }

  // ================= 7. Wire Events =================

  function bindEvents() {
    $("#daySelectDropdown").addEventListener("change", (e) => loadDay(e.target.value));

    $$("#dutyFilterBar .seg-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#dutyFilterBar .seg-pill").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.dutyFilter = btn.dataset.duty;
        renderStep1Topics();
      });
    });

    $$("#geneCatFilterBar .seg-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#geneCatFilterBar .seg-pill").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.geneCatFilter = btn.dataset.gcat;
        renderGenesDeck();
      });
    });

    $("#chkMultiGeneMode").addEventListener("change", (e) => {
      state.multiGeneMode = e.target.checked;
      if (!state.multiGeneMode && state.implantedGeneIds.length > 1) {
        state.implantedGeneIds = [state.implantedGeneIds[0]];
        renderGenesDeck();
        updateFusionFormulaBar();
      }
    });

    $("#btnClearImplantedGenes").addEventListener("click", () => {
      state.implantedGeneIds = [];
      localStorage.setItem(GENE_SEL_KEY, "[]");
      renderGenesDeck();
      updateFusionFormulaBar();
    });

    // Quick multi-file upload button & drag-drop onto gene bay
    $("#quickGeneFileInput").addEventListener("change", (e) => {
      if (e.target.files?.length) {
        uploadSkillFilesDirect(e.target.files, "direct", false);
        e.target.value = "";
      }
    });

    const geneDrop = $("#geneDropArea");
    geneDrop.addEventListener("dragover", (e) => {
      e.preventDefault();
      geneDrop.classList.add("dragover");
    });
    geneDrop.addEventListener("dragleave", () => geneDrop.classList.remove("dragover"));
    geneDrop.addEventListener("drop", (e) => {
      e.preventDefault();
      geneDrop.classList.remove("dragover");
      if (e.dataTransfer?.files?.length) {
        uploadSkillFilesDirect(e.dataTransfer.files, "direct", false);
      }
    });

    // Top & Stage modals
    $("#btnTopUploadGenes").addEventListener("click", () => openGeneModalTab("upload"));
    $("#btnOpenDistillGeneModal").addEventListener("click", () => openGeneModalTab("distill"));
    $("#btnOpenManualGeneModal").addEventListener("click", () => openGeneEditorModal(null));

    $$("#geneModalTabs .seg-pill").forEach((b) => {
      b.addEventListener("click", () => openGeneModalTab(b.dataset.gtab));
    });

    const batchInp = $("#batchGeneFiles");
    batchInp.addEventListener("change", () => {
      if (batchInp.files?.length) {
        $("#batchGeneFilesLabel").textContent = `已选择 ${batchInp.files.length} 个文件：${Array.from(batchInp.files)
          .map((f) => f.name)
          .join("、")}`;
      }
    });

    $("#btnSubmitBatchUpload").addEventListener("click", () => {
      if (!batchInp.files?.length) return toast("请先选择本地 Skill 文件");
      uploadSkillFilesDirect(batchInp.files, $("#uploadParseMode").value, $("#chkUploadShareGlobal").checked);
    });

    $("#btnRunGeneDistill").addEventListener("click", async () => {
      const btn = $("#btnRunGeneDistill");
      const txt = ($("#distillInput").value || "").trim();
      if (txt.length < 15) return toast("请贴入样稿或填写至少 15 字的风格要求");
      btn.disabled = true;
      btn.textContent = "⏳ 正在炼制新口吻基因…";
      try {
        const res = await api("/api/genes/distill", {
          method: "POST",
          json: {
            name: $("#distillName").value,
            category: $("#distillCat").value,
            samplesOrBrief: txt,
            shareGlobal: $("#chkDistillShareGlobal").checked,
          },
        });
        state.genes = res.genes || [];
        if (res.newGeneId) {
          state.implantedGeneIds = state.multiGeneMode ? [...state.implantedGeneIds, res.newGeneId] : [res.newGeneId];
        }
        $("#distillInput").value = "";
        $("#distillName").value = "";
        $("#geneModal").classList.add("hidden");
        renderGenesDeck();
        updateFusionFormulaBar();
        toast("新 Skill 基因已炼成并自动植入卡槽！");
      } catch (e) {
        toast(e.message);
      } finally {
        btn.disabled = false;
        btn.textContent = "🧪 一键炼成可植入 Skill 基因";
      }
    });

    $("#btnSaveManualGene").addEventListener("click", async () => {
      try {
        const res = await api("/api/genes/save", {
          method: "POST",
          json: {
            id: $("#editGeneId").value || null,
            name: $("#editGeneName").value,
            category: $("#editGeneCat").value,
            tagline: $("#editGeneTagline").value,
            tone_keywords: $("#editGeneKeywords").value,
            taboo_words: $("#editGeneTaboos").value,
            content_md: $("#editGeneMd").value,
            is_shared: $("#chkEditShareGlobal").checked,
          },
        });
        state.genes = res.genes || [];
        if (res.savedGeneId) {
          state.implantedGeneIds = state.multiGeneMode
            ? Array.from(new Set([...state.implantedGeneIds, res.savedGeneId]))
            : [res.savedGeneId];
        }
        $("#geneModal").classList.add("hidden");
        renderGenesDeck();
        updateFusionFormulaBar();
        toast("Skill 基因已保存并植入！");
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnDeleteCurrentGene").addEventListener("click", async () => {
      const gid = Number($("#editGeneId").value);
      if (!gid) return;
      try {
        const res = await api(`/api/genes/${gid}/delete`, { method: "POST" });
        state.genes = res.genes || [];
        state.implantedGeneIds = state.implantedGeneIds.filter((id) => id !== gid);
        $("#geneModal").classList.add("hidden");
        renderGenesDeck();
        updateFusionFormulaBar();
        toast("已删除该本地基因");
      } catch (e) {
        toast(e.message);
      }
    });

    // Recording ingest modal
    let ingTab = "audio";
    const openIngest = () => {
      $("#ingDate").value = state.currentDate || new Date().toISOString().slice(0, 10);
      $("#ingestModal").classList.remove("hidden");
    };
    $("#btnTopIngestRecording").addEventListener("click", openIngest);
    $("#btnStage1Ingest").addEventListener("click", openIngest);

    $$("#ingestTabs .seg-pill").forEach((b) => {
      b.addEventListener("click", () => {
        ingTab = b.dataset.itab;
        $$("#ingestTabs .seg-pill").forEach((x) => x.classList.toggle("active", x === b));
        $("#ingAudioPane").classList.toggle("hidden", ingTab !== "audio");
        $("#ingTextPane").classList.toggle("hidden", ingTab !== "text");
      });
    });

    const ingFile = $("#ingAudioFile");
    ingFile.addEventListener("change", () => {
      if (ingFile.files?.[0]) {
        $("#ingAudioFileLabel").textContent = `已选：${ingFile.files[0].name}`;
        if (!$("#ingTitle").value) $("#ingTitle").value = ingFile.files[0].name.replace(/\.[^.]+$/, "");
      }
    });

    $("#btnRunIngest").addEventListener("click", async () => {
      const btn = $("#btnRunIngest");
      const busy = $("#ingBusyBar");
      const dateVal = $("#ingDate").value || new Date().toISOString().slice(0, 10);
      const titleVal = ($("#ingTitle").value || `${dateVal} 录音复盘`).trim();
      const hintVal = ($("#ingSpeakerHint").value || "").trim();

      btn.disabled = true;
      busy.classList.remove("hidden");
      try {
        let res;
        if (ingTab === "audio") {
          const f = ingFile.files?.[0];
          if (!f) throw new Error("请先选择录音音频或字幕文件");
          const fd = new FormData();
          fd.append("file", f);
          fd.append("date", dateVal);
          fd.append("title", titleVal);
          fd.append("speakerHint", hintVal);
          res = await api("/api/ingest/upload", { method: "POST", body: fd });
          ingFile.value = "";
          $("#ingAudioFileLabel").textContent = "点击选择或拖拽今日录音 (.m4a / .mp3 / .wav / .srt / .txt)";
        } else {
          const rawText = ($("#ingRawText").value || "").trim();
          if (rawText.length < 20) throw new Error("请粘贴至少 20 字以上的录音文字或素材");
          res = await api("/api/ingest/text", {
            method: "POST",
            json: { date: dateVal, title: titleVal, speakerHint: hintVal, rawText },
          });
          $("#ingRawText").value = "";
        }
        $("#ingTitle").value = "";
        $("#ingestModal").classList.add("hidden");
        const bootData = await api("/api/bootstrap");
        state.days = bootData.days || [];
        renderDayDropdown();
        await loadDay(dateVal);
        toast(`录音总结完成！已识别出 ${res.result.topicsCreated} 张候选选题卡`);
      } catch (e) {
        toast(e.message);
      } finally {
        btn.disabled = false;
        busy.classList.add("hidden");
      }
    });

    // Custom topic
    $("#btnOpenCustomTopic").addEventListener("click", () => {
      $("#ctDate").value = state.currentDate || new Date().toISOString().slice(0, 10);
      $("#customTopicModal").classList.remove("hidden");
    });
    $("#btnSubmitCustomTopic").addEventListener("click", async () => {
      try {
        const res = await api("/api/topics/custom", {
          method: "POST",
          json: {
            duty: $("#ctDuty").value,
            date: $("#ctDate").value,
            title: $("#ctTitle").value,
            hook_3s: $("#ctHook").value,
            takeaway: $("#ctTakeaway").value,
          },
        });
        $("#customTopicModal").classList.add("hidden");
        $("#ctTitle").value = "";
        $("#ctHook").value = "";
        $("#ctTakeaway").value = "";
        await loadDay(res.topic.date);
        state.selectedTopicId = res.topic.id;
        renderStep1Topics();
        updateFusionFormulaBar();
        toast("已创建并选中该命题，现在可选择任意基因点击融合生成！");
      } catch (e) {
        toast(e.message);
      }
    });

    // Generation & Editor actions
    $("#btnLaunchFusionGenerate").addEventListener("click", () => launchFusionGeneration(false));
    $("#btnReviseWithGene").addEventListener("click", () => launchFusionGeneration(true));
    $("#editorBody").addEventListener("input", triggerLiveLint);

    $("#btnCopyScript").addEventListener("click", async () => {
      const txt = ($("#editorBody").value || "").trim();
      if (!txt) return toast("暂无正文可复制");
      await navigator.clipboard.writeText(txt);
      toast("口播终稿已复制到剪贴板！");
    });

    $("#btnSaveManualEdit").addEventListener("click", async () => {
      if (!state.currentDraft?.id) return toast("请先生成一篇稿件");
      try {
        const res = await api(`/api/drafts/${state.currentDraft.id}/save`, {
          method: "POST",
          json: { title: $("#editorTitleInput").value, bodyText: $("#editorBody").value },
        });
        state.currentDraft = res.draft;
        const idx = state.drafts.findIndex((d) => d.id === res.draft.id);
        if (idx !== -1) state.drafts[idx] = res.draft;
        renderLint(res.lint);
        renderDraftVersionsStrip();
        toast("手改内容已保存");
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnAbsorbToGene").addEventListener("click", async () => {
      if (!state.currentDraft?.id) return toast("请先生成一篇稿件");
      if (!state.implantedGeneIds.length) return toast("请先在 STEP 02 点选一枚目标 Skill 基因");
      try {
        await api(`/api/drafts/${state.currentDraft.id}/save`, {
          method: "POST",
          json: { title: $("#editorTitleInput").value, bodyText: $("#editorBody").value },
        });
        const res = await api(`/api/drafts/${state.currentDraft.id}/absorb-to-gene`, {
          method: "POST",
          json: { geneId: state.implantedGeneIds[0] },
        });
        state.genes = res.genes || [];
        if (res.geneId && !state.implantedGeneIds.includes(res.geneId)) {
          state.implantedGeneIds = [res.geneId];
        }
        renderGenesDeck();
        updateFusionFormulaBar();
        toast("已把这篇定稿作为标杆语感吸收进当前基因！");
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnBuildBroll").addEventListener("click", async () => {
      if (!state.currentDraft?.id) return toast("请先生成口播稿");
      const btn = $("#btnBuildBroll");
      btn.disabled = true;
      btn.textContent = "⏳ 正在生成匹配当前基因风格的 5 档 B-roll…";
      try {
        const res = await api(`/api/drafts/${state.currentDraft.id}/broll`, { method: "POST" });
        state.currentDraft = res.draft;
        $("#brollPre").textContent = res.draft.broll_pack_md;
        $("#brollCard").classList.remove("hidden");
        $("#brollCard").scrollIntoView({ behavior: "smooth" });
        toast("Gate 3 后期包装生产单已生成！");
      } catch (e) {
        toast(e.message);
      } finally {
        btn.disabled = false;
        btn.textContent = "🎬 升出 5 档 B-roll 分镜 & 四平台外壳";
      }
    });

    $("#btnCopyBroll").addEventListener("click", async () => {
      await navigator.clipboard.writeText($("#brollPre").textContent || "");
      toast("后期生产单已复制");
    });

    // Settings Modal
    $("#btnOpenSettingsModal").addEventListener("click", openSettingsModal);
    $("#btnProbeModels").addEventListener("click", async () => {
      try {
        const res = await api("/api/settings/probe-models", {
          method: "POST",
          json: { baseUrl: $("#setBaseUrl").value, apiKey: $("#setApiKey").value },
        });
        const wrap = $("#probedModelsWrap");
        wrap.classList.remove("hidden");
        wrap.innerHTML = (res.models || [])
          .slice(0, 35)
          .map((m) => `<button type="button" class="btn btn-secondary btn-sm" data-pick-m="${esc(m)}">${esc(m)}</button>`)
          .join("");
        wrap.querySelectorAll("[data-pick-m]").forEach((b) => {
          b.addEventListener("click", () => ($("#setModel").value = b.dataset.pickM));
        });
        toast(`连通成功，发现 ${res.models.length} 个模型`);
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnSaveGateway").addEventListener("click", async () => {
      try {
        const res = await api("/api/settings/model", {
          method: "POST",
          json: {
            adminPasscode: $("#admPasscode").value,
            provider: $("#setProvider").value,
            baseUrl: $("#setBaseUrl").value,
            model: $("#setModel").value,
            apiKey: $("#setApiKey").value,
            asrMode: $("#setAsrMode").value,
            asrModel: $("#setAsrModel").value,
          },
        });
        state.engineStatus.hasApiKey = res.hasApiKey;
        state.engineStatus.apiKeyMasked = res.apiKeyMasked;
        state.engineStatus.model = $("#setModel").value;
        renderEngineStatus();
        toast("模型与语音网关已保存生效");
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnNewBaseSkill").addEventListener("click", () => {
      $("#bsEditId").value = "";
      $("#bsEditName").value = "";
      $("#bsEditDesc").value = "";
      $("#bsEditMd").value = "";
      $("#baseSkillEditForm").classList.remove("hidden");
    });
    $("#btnCancelBsEdit").addEventListener("click", () => $("#baseSkillEditForm").classList.add("hidden"));
    $("#btnSaveBsEdit").addEventListener("click", async () => {
      try {
        const res = await api("/api/settings/base-skills", {
          method: "POST",
          json: {
            adminPasscode: $("#admPasscode").value,
            id: $("#bsEditId").value || null,
            name: $("#bsEditName").value,
            category: $("#bsEditCat").value,
            description: $("#bsEditDesc").value,
            content_md: $("#bsEditMd").value,
          },
        });
        state.baseSkills = res.baseSkills || [];
        $("#baseSkillEditForm").classList.add("hidden");
        renderSettingsBaseSkills();
        renderBaseSkillsBay();
        toast("原本基础写稿 Skill 已更新！");
      } catch (e) {
        toast(e.message);
      }
    });

    // Transcript Modal
    $$("#trModePills .seg-pill").forEach((b) => {
      b.addEventListener("click", () => {
        state.trMode = b.dataset.tmode;
        renderTranscriptText();
      });
    });
    $("#trSearch").addEventListener("input", renderTranscriptText);

    // Close modals
    $$("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => $(`#${btn.dataset.close}`).classList.add("hidden"));
    });

    // Teleprompter
    $("#btnOpenTeleprompter").addEventListener("click", () => {
      const txt = ($("#editorBody").value || "").trim();
      if (!txt) return toast("请先生成或输入口播正文");
      $("#tpTitle").textContent = $("#editorTitleInput").value || "车载/工位全屏提词器";
      $("#tpContent").textContent = txt;
      $("#tpViewport").scrollTop = 0;
      $("#teleprompterOverlay").classList.remove("hidden");
    });

    const stopTp = () => {
      state.tpPlaying = false;
      if (state.tpRaf) cancelAnimationFrame(state.tpRaf);
      $("#btnTpPlay").textContent = "▶ 开始滚屏 (Space)";
    };
    const toggleTp = () => {
      if (state.tpPlaying) return stopTp();
      state.tpPlaying = true;
      $("#btnTpPlay").textContent = "⏸ 暂停滚屏 (Space)";
      const loop = () => {
        if (!state.tpPlaying) return;
        $("#tpViewport").scrollTop += Number($("#tpSpeed").value || 4) * 0.38;
        state.tpRaf = requestAnimationFrame(loop);
      };
      state.tpRaf = requestAnimationFrame(loop);
    };
    $("#btnTpPlay").addEventListener("click", toggleTp);
    $("#btnTpExit").addEventListener("click", () => {
      stopTp();
      $("#teleprompterOverlay").classList.add("hidden");
    });
    $("#btnTpMirror").addEventListener("click", () => $("#tpContent").classList.toggle("mirrored"));
    $("#tpFont").addEventListener("input", (e) => ($("#tpContent").style.fontSize = `${e.target.value}px`));

    document.addEventListener("keydown", (e) => {
      if ($("#teleprompterOverlay").classList.contains("hidden")) return;
      if (e.code === "Space") {
        e.preventDefault();
        toggleTp();
      } else if (e.code === "Escape") {
        stopTp();
        $("#teleprompterOverlay").classList.add("hidden");
      }
    });
  }

  bindEvents();
  boot();
})();
