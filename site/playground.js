"use strict";

(function () {
  const D = window.ARM_DATA;
  const root = document.getElementById("pg-root");
  if (!D || !root) return;

  const S = D.playgroundScenarios;
  const STEP_MS = 1080;
  const TOUR_PAUSE_MS = 1600;

  const el = {
    stage: document.getElementById("pg-stage"),
    wires: document.getElementById("pg-wires"),
    userZone: document.getElementById("zone-user"),
    userMsg: document.getElementById("pg-user-msg"),
    turnPill: document.getElementById("pg-turn-pill"),
    reasoner: document.getElementById("zone-reasoner"),
    harness: document.getElementById("zone-harness"),
    memorizer: document.getElementById("zone-memorizer"),
    lock: document.getElementById("zone-lock"),
    ctxVal: document.getElementById("pg-ctx-val"),
    ctxBar: document.getElementById("pg-ctx-bar"),
    fgState: document.getElementById("pg-fg-state"),
    qaContent: document.getElementById("pg-qa-content"),
    bgLog: document.getElementById("pg-bg-log"),
    narrator: document.getElementById("pg-narrator"),
    narratorText: document.getElementById("pg-narrator-text"),
    workingSlots: document.getElementById("pg-working-slots"),
    deltaList: document.getElementById("pg-delta-list"),
    deltaBox: document.getElementById("har-delta-box"),
    gateBox: document.getElementById("har-gate-box"),
    gateStatus: document.getElementById("pg-gate-status"),
    commits: document.getElementById("pg-commits"),
    rejects: document.getElementById("pg-rejects"),
    bgBadge: document.getElementById("pg-bg-badge"),
    trajDock: document.getElementById("pg-traj-dock"),
    epDock: document.getElementById("pg-ep-dock"),
    semDock: document.getElementById("pg-sem-dock"),
    trajList: document.getElementById("pg-traj-list"),
    epList: document.getElementById("pg-ep-list"),
    semList: document.getElementById("pg-sem-list"),
    colTraj: document.querySelector("#zone-memorizer .col-traj"),
    colEp: document.querySelector("#zone-memorizer .col-ep"),
    colSem: document.querySelector("#zone-memorizer .col-sem"),
    pipeSteps: [...document.querySelectorAll("#pg-pipeline .pipe-step")],
    pipeHint: document.getElementById("pg-pipe-hint"),
    stepPrev: document.getElementById("pg-step-prev"),
    stepNext: document.getElementById("pg-step-next"),
    autoBtn: document.getElementById("pg-auto-btn"),
    resetBtn: document.getElementById("pg-reset-btn"),
    layerMini: document.getElementById("layer-mini-grid"),
    actQuery: document.getElementById("act-query"),
    actAdd: document.getElementById("act-add"),
    actUpdate: document.getElementById("act-update"),
    actFault: document.getElementById("act-fault"),
    modeBtns: [...document.querySelectorAll("#pg-root .mode-btn")]
  };

  let state = null;
  let timeline = [];
  let timelineIdx = 5;
  let tourLoopActive = false;
  let tourCursor = 0;
  let playTimer = null;
  let wireSyncRaf = null;
  let activePulse = null;
  let pulseTimer = null;
  let holdQueryUntil = 0;

  function cloneSnapshot(snap) {
    return {
      trajectories: snap.trajectories.map(x => ({ ...x })),
      episodic: snap.episodic.map(x => ({ ...x, prov: [...x.prov] })),
      semantic: snap.semantic.map(x => ({ ...x, provE: [...x.provE] })),
      deltas: [...snap.deltas],
      commits: snap.commits,
      rejects: snap.rejects
    };
  }

  function clearPlayTimer() {
    if (playTimer) {
      clearTimeout(playTimer);
      playTimer = null;
    }
  }

  function clearZoneLights() {
    [el.colTraj, el.colEp, el.colSem].forEach(c => {
      if (c) c.classList.remove("stage-lit", "stage-lit-green", "stage-lit-red");
    });
    if (el.userZone) el.userZone.classList.remove("zone-lit");
    if (el.reasoner) el.reasoner.classList.remove("zone-lit");
  }

  function lightStageZone(zoneKey, cls) {
    clearZoneLights();
    if (zoneKey === "reasoner") {
      if (el.userZone) el.userZone.classList.add("zone-lit");
      if (el.reasoner) el.reasoner.classList.add("zone-lit");
      return;
    }
    const map = { traj: el.colTraj, ep: el.colEp, sem: el.colSem };
    if (zoneKey && map[zoneKey]) map[zoneKey].classList.add(cls || "stage-lit");
  }

  function syncAutoBtnUI() {
    const isPlaying = tourLoopActive || !!playTimer;
    el.autoBtn.setAttribute("aria-pressed", String(isPlaying));
    el.autoBtn.innerHTML = isPlaying
      ? `<i data-lucide="pause" class="ic sm"></i> <span>Pause</span>`
      : `<i data-lucide="play" class="ic sm"></i> <span>Auto Play</span>`;
    if (window.refreshIcons) window.refreshIcons();
  }

  function stopPlayback() {
    tourLoopActive = false;
    clearPlayTimer();
    syncAutoBtnUI();
  }

  function syncWiresUntilSettled(durationMs) {
    if (wireSyncRaf) cancelAnimationFrame(wireSyncRaf);
    const t0 = performance.now();
    const limit = durationMs || 380;
    function step(now) {
      drawWires();
      if (now - t0 < limit) {
        wireSyncRaf = requestAnimationFrame(step);
      } else {
        wireSyncRaf = null;
        drawWires();
      }
    }
    wireSyncRaf = requestAnimationFrame(step);
  }

  function renderLayerFooter() {
    if (!el.layerMini) return;
    el.layerMini.innerHTML = D.memoryHierarchy.map(l => `
      <div class="lmini">
        <div class="lmini-top"><i data-lucide="${l.icon}" class="ic sm" style="color:var(--blue)"></i> ${l.layer} · ${l.name}</div>
        <p>${l.content}</p>
        <div class="lmini-foot"><span class="lmini-vis">Visibility: ${l.access}</span><span class="lmini-rule">${l.rule}</span></div>
      </div>
    `).join("");
    if (window.refreshIcons) window.refreshIcons();
  }

  function allocT() { const n = state.nextT; state.nextT += 1; return { id: `τ${n}`, role: `Turn ${n}`, num: n }; }
  function allocE() { const id = `e${state.nextE}`; state.nextE += 1; return id; }
  function allocS() { const id = `s${state.nextS}`; state.nextS += 1; return id; }

  function formatReplyHtml(replyText, noteText) {
    const note = noteText ? ` <span style="color:var(--ink-3);font-size:12.5px;">${noteText}</span>` : "";
    return `<span><strong>Reply:</strong> ${replyText}${note}</span>`;
  }

  // Opening 6-step replayable timeline (paper-native τ/e/s/prov/Δ identifiers + plain English explanations)
  function buildInitialTimeline() {
    const init = S.initial;
    const base = {
      trajectories: init.trajectories.slice(0, 2).map(x => ({ ...x })),
      episodic: init.episodic.slice(0, 1).map(x => ({ ...x, prov: [...x.prov] })),
      semantic: [{ ...init.semantic[0], status: "active", replacedBy: undefined, provE: [...init.semantic[0].provE] }],
      deltas: ["s1 [active]"],
      commits: 1,
      rejects: 0
    };
    const f2Snap = cloneSnapshot(base);
    f2Snap.trajectories.push(...init.trajectories.slice(2).map(x => ({ ...x })));

    const f3Snap = cloneSnapshot(f2Snap);
    f3Snap.episodic.push(...init.episodic.slice(1).map(x => ({ ...x, prov: [...x.prov] })));

    const f4Snap = cloneSnapshot(f3Snap);
    f4Snap.semantic[0].status = "superseded";
    f4Snap.semantic[0].replacedBy = "s2";
    f4Snap.semantic.push({ ...init.semantic[1], provE: [...init.semantic[1].provE] });

    const f5Snap = cloneSnapshot(f4Snap);
    f5Snap.commits = 2;

    const f6Snap = cloneSnapshot(f5Snap);
    f6Snap.deltas = [...init.deltas];

    const uMsg = `"${init.trajectories[2].text}"`;
    const rReply = formatReplyHtml(init.trajectories[2].reply, "· recorded as τ3, τ4");

    return [
      {
        step: 1, mode: "active", snap: base, userText: uMsg, turnTag: "Turn #3–4",
        fgHtml: formatReplyHtml(init.trajectories[2].reply, "· answered immediately"),
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: "s1",
        zone: "reasoner", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: "Step 1/6 · Foreground Reply", pulse: "input", blocked: false,
        bgCaption: "Step 1 · User sends a message and Foreground Reasoner responds immediately"
      },
      {
        step: 2, mode: "active", snap: f2Snap, userText: uMsg, turnTag: "Turn #3–4", fgHtml: rReply,
        stagingTrajIds: ["τ3", "τ4"], stagingEpIds: [], tracedSemId: null,
        zone: "traj", zoneCls: "stage-lit", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: "Step 2/6 · Trajectory Logged", pulse: "record", pulseTarget: "τ4", blocked: true,
        bgCaption: "Step 2 · Harness logs the conversation turn into Level 1 Trajectory (τ3, τ4)"
      },
      {
        step: 3, mode: "active", snap: f3Snap, userText: uMsg, turnTag: "Turn #3–4", fgHtml: rReply,
        stagingTrajIds: ["τ3", "τ4"], stagingEpIds: ["e2", "e3"], tracedSemId: null,
        zone: "ep", zoneCls: "stage-lit-green", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: "Step 3/6 · Episodic Events", pulse: null, blocked: true,
        bgCaption: "Step 3 · Background Memorizer summarizes τ3, τ4 into append-only Episodic events (e2, e3)"
      },
      {
        step: 4, mode: "active", snap: f4Snap, userText: uMsg, turnTag: "Turn #3–4", fgHtml: rReply,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: "s2",
        zone: "sem", zoneCls: "stage-lit", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: "Step 4/6 · Semantic Revision", pulse: null, blocked: true,
        bgCaption: "Step 4 · Background Memorizer marks s1 superseded and creates active s2 with prov(e2, e3)"
      },
      {
        step: 5, mode: "active", snap: f5Snap, userText: uMsg, turnTag: "Turn #3–4", fgHtml: rReply,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: "s2",
        zone: null, gateOk: true, gateMsg: "Verified: s1 → s2", flash: "gate-green",
        bgStatus: "Step 5/6 · Verified", pulse: null, blocked: true,
        bgCaption: "Step 5 · Harness verifies provenance links (s2 → e2, e3 → τ3, τ4) before committing"
      },
      {
        step: 6, mode: "all-done", snap: f6Snap, userText: uMsg, turnTag: "Turn #3–4", fgHtml: rReply,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: "s2",
        zone: null, gateOk: true, gateMsg: "Provenance verified", flash: "delta-green",
        bgStatus: "Idle · Ready", pulse: "sync", blocked: false,
        bgCaption: "Incremental Compression · Click any Semantic Memory card or step (1–6) to explore"
      }
    ];
  }

  function commitFinalFrameIfPending() {
    if (timeline.length > 0 && timelineIdx < timeline.length - 1) {
      applyTimelineFrame(timeline.length - 1, true);
    }
  }

  function currentSnapshot() {
    return {
      trajectories: state.trajectories,
      episodic: state.episodic,
      semantic: state.semantic,
      deltas: state.deltas,
      commits: state.commits,
      rejects: state.rejects
    };
  }

  function makeInitialState() {
    const init = S.initial;
    return {
      mode: root.dataset.mode || "arm",
      nextT: init.nextT,
      nextE: init.nextE,
      nextS: init.nextS,
      trajectories: [],
      episodic: [],
      semantic: [],
      deltas: [],
      eventIdx: 0,
      extraCycle: 0,
      queryCursor: 0,
      commits: 2,
      rejects: 0,
      tracedSemId: null,
      loggedTrajId: null,
      stagingTrajIds: [],
      stagingEpIds: [],
      rejectedTempCard: null,
      lastAddedIds: new Set(),
      bgStatusText: "Idle · Ready"
    };
  }

  function syncPipelineBar(frame) {
    const activeStep = frame ? frame.step : 6;
    const mode = frame ? frame.mode : "all-done";
    el.pipeSteps.forEach(btn => {
      const n = Number(btn.dataset.pstep);
      btn.classList.remove("active", "done", "fail");
      btn.disabled = timeline.length === 0;
      if (mode === "all-done") {
        btn.classList.add("done");
      } else if (n < activeStep) {
        btn.classList.add("done");
      } else if (n === activeStep) {
        btn.classList.add(mode);
      }
    });
    if (el.pipeHint) el.pipeHint.textContent = `${timelineIdx + 1} / ${timeline.length}`;
    if (el.stepPrev) el.stepPrev.disabled = timelineIdx <= 0;
    if (el.stepNext) el.stepNext.disabled = timelineIdx >= timeline.length - 1;
  }

  function flashModule(node, cls, ms) {
    if (!node) return;
    node.classList.remove("flash-green", "flash-red");
    void node.offsetWidth;
    node.classList.add(cls);
    setTimeout(() => node.classList.remove(cls), ms || 750);
  }

  function triggerPulse(kind, targetId, durationMs) {
    clearTimeout(pulseTimer);
    activePulse = kind ? { kind, targetId: targetId || null } : null;
    drawWires();
    if (activePulse && durationMs) {
      pulseTimer = setTimeout(() => {
        activePulse = null;
        drawWires();
      }, durationMs);
    }
  }

  function syncForegroundState(frame, customUserText, customTurnTag, customQaHtml) {
    const isSyncBlocked = state.mode === "sync" && frame && frame.blocked;
    const isCoupled = state.mode === "incontext";
    el.lock.hidden = !isSyncBlocked;

    if (el.fgState) {
      if (isSyncBlocked) {
        el.fgState.className = "fg-state-pill blocked";
        el.fgState.innerHTML = `<i class="fg-dot"></i><span>Blocked</span>`;
      } else if (isCoupled) {
        el.fgState.className = "fg-state-pill coupled";
        el.fgState.innerHTML = `<i class="fg-dot"></i><span>Coupled</span>`;
      } else {
        el.fgState.className = "fg-state-pill active";
        el.fgState.innerHTML = `<i class="fg-dot"></i><span>Non-Blocking</span>`;
      }
    }

    if (customQaHtml) {
      if (el.userMsg && customUserText) el.userMsg.textContent = customUserText;
      if (el.turnPill && customTurnTag) el.turnPill.textContent = customTurnTag;
      el.qaContent.innerHTML = customQaHtml;
      return;
    }
    if (!isSyncBlocked && performance.now() < holdQueryUntil) return;

    if (frame) {
      if (el.userMsg && frame.userText) el.userMsg.textContent = frame.userText;
      if (el.turnPill && frame.turnTag) el.turnPill.textContent = frame.turnTag;
      if (frame.fgHtml) el.qaContent.innerHTML = frame.fgHtml;
    }
  }

  function formatNarrator(frame) {
    if (!frame) return "";
    const isZh = window.getArmLang && window.getArmLang() === "zh";
    if (!isZh) return frame.bgCaption || "";
    if (!frame.gateOk) return "Step 5 · Harness 拦截了无原文出处的候选事实，拒绝写入并退回重生。";
    const zhSteps = {
      1: "Step 1 · 前台 Reasoner 立即回复用户，零阻塞。",
      2: "Step 2 · Harness 将原始对话写入 Level 1 轨迹（τ）。",
      3: "Step 3 · 后台 Memorizer 将轨迹压缩为只追加的情景事件（E）。",
      4: "Step 4 · 后台 Memorizer 提炼并更新带状态的语义事实（S）。",
      5: "Step 5 · Harness 确定性校验每条出处链接（S → E → τ）。",
      6: "Step 6 · 仅同步变更的语义增量（Δt）回前台 Reasoner。",
    };
    return zhSteps[frame.step] || frame.bgCaption || "";
  }

  function applyTimelineFrame(idx, silent) {
    if (!timeline.length) return;
    timelineIdx = Math.max(0, Math.min(timeline.length - 1, idx));
    const frame = timeline[timelineIdx];
    const s = cloneSnapshot(frame.snap);

    state.trajectories = s.trajectories;
    state.episodic = s.episodic;
    state.semantic = s.semantic;
    state.deltas = s.deltas;
    state.commits = s.commits;
    state.rejects = s.rejects;
    state.stagingTrajIds = [...(frame.stagingTrajIds || [])];
    state.stagingEpIds = [...(frame.stagingEpIds || [])];
    state.tracedSemId = frame.tracedSemId || null;
    if (performance.now() >= holdQueryUntil) state.loggedTrajId = null;
    state.rejectedTempCard = frame.rejectedTempCard ? { ...frame.rejectedTempCard } : null;
    state.bgStatusText = frame.bgStatus || "Idle · Ready";
    state.lastAddedIds = new Set(silent ? [] : (frame.addedIds || []));

    lightStageZone(frame.zone, frame.zoneCls);

    el.gateStatus.className = frame.gateOk ? "gate-status ok" : "gate-status fail";
    el.gateStatus.innerHTML = frame.gateOk
      ? `<i data-lucide="check-circle-2" class="ic sm"></i> <span>${frame.gateMsg}</span>`
      : `<i data-lucide="shield-alert" class="ic sm"></i> <span>${frame.gateMsg}</span>`;
    if (window.refreshIcons) window.refreshIcons();

    el.harness.classList.toggle("shake", !silent && !!frame.shake);
    if (!silent) {
      if (frame.flash === "gate-green") flashModule(el.gateBox, "flash-green", 820);
      else if (frame.flash === "gate-red") flashModule(el.gateBox, "flash-red", 900);
      else if (frame.flash === "delta-green") flashModule(el.deltaBox, "flash-green", 820);
    }

    if (el.bgLog && frame.bgCaption) el.bgLog.textContent = frame.bgCaption;
    if (el.narrator && el.narratorText) {
      el.narrator.classList.toggle("is-error", !frame.gateOk);
      el.narratorText.textContent = formatNarrator(frame);
    }
    syncForegroundState(frame, null, null, null);
    syncPipelineBar(frame);
    renderCards(true);

    if (!silent && frame.pulse) {
      triggerPulse(frame.pulse, frame.pulseTarget, STEP_MS);
    } else {
      triggerPulse(null, null, 0);
    }
  }

  function playFromCurrentStep() {
    clearPlayTimer();
    syncAutoBtnUI();
    if (timelineIdx < timeline.length - 1) {
      playTimer = setTimeout(() => {
        playTimer = null;
        applyTimelineFrame(timelineIdx + 1, false);
        playFromCurrentStep();
      }, STEP_MS);
      syncAutoBtnUI();
    } else if (tourLoopActive) {
      playTimer = setTimeout(() => {
        playTimer = null;
        if (!tourLoopActive) return;
        runNextTourOperation();
      }, TOUR_PAUSE_MS);
      syncAutoBtnUI();
    } else {
      syncAutoBtnUI();
    }
  }

  function computeContextLoad() {
    if (state.mode === "incontext") {
      return Math.min(96, 22 + state.trajectories.length * 7 + state.semantic.length * 5);
    }
    const activeCount = state.semantic.filter(s => s.status === "active").length;
    return Math.min(36, 20 + Math.min(5, activeCount) * 3);
  }

  function getTraceChain(semId) {
    if (!semId) return null;
    const sem = state.semantic.find(x => x.id === semId);
    if (!sem) return null;
    const epIds = [...sem.provE];
    const trajIds = [];
    epIds.forEach(eid => {
      const ep = state.episodic.find(x => x.id === eid);
      if (ep) {
        ep.prov.forEach(tid => {
          if (!trajIds.includes(tid)) trajIds.push(tid);
        });
      }
    });
    const peerId = sem.replacedBy || sem.replaces || null;
    return { sem, epIds, trajIds, peerId };
  }

  function syncBgBadge() {
    if (timelineIdx < timeline.length - 1 && timeline.length > 0) {
      el.bgBadge.className = "bg-status-badge";
      el.bgBadge.textContent = state.bgStatusText;
      el.bgBadge.title = "";
      return;
    }
    const chain = getTraceChain(state.tracedSemId);
    if (chain) {
      const eStr = chain.epIds.join(", ");
      const tStr = chain.trajIds.join(", ");
      el.bgBadge.className = "bg-status-badge tracing";
      el.bgBadge.textContent = `Pinned: ${chain.sem.id} → ${eStr} → ${tStr} ✕`;
      el.bgBadge.title = "Click to unpin floating provenance layer";
      return;
    }
    el.bgBadge.className = "bg-status-badge";
    el.bgBadge.textContent = state.bgStatusText;
    el.bgBadge.title = "";
  }

  function trajCardHtml(t, cls) {
    const isNew = state.lastAddedIds.has(`traj-${t.id}`) ? "is-new" : "";
    const replyLine = t.reply ? `<div class="mc-reply">Agent: ${t.reply}</div>` : "";
    return `
      <div class="mem-card card-traj ${cls} ${isNew}" data-card-id="traj-${t.id}" data-raw-id="${t.id}">
        <div class="mc-top"><span class="mc-id">${t.role || "Turn"} (${t.id})</span><span class="mc-badge">Raw Log</span></div>
        <div class="mc-text">"${t.text}"</div>
        ${replyLine}
      </div>
    `;
  }

  function epCardHtml(e, cls) {
    const isNew = state.lastAddedIds.has(`ep-${e.id}`) ? "is-new" : "";
    const fanTag = e.prov.length > 1 ? `<span class="mc-fan ep-fan">1→${e.prov.length}</span>` : "";
    return `
      <div class="mem-card card-ep ${cls} ${isNew}" data-card-id="ep-${e.id}" data-raw-id="${e.id}">
        <div class="mc-top">
          <span class="mc-id">Event (${e.id})</span>
          <span class="mc-top-right">${fanTag}<span class="mc-badge">episodic</span></span>
        </div>
        <div class="mc-text">${e.text}</div>
        <div class="mc-prov"><span>From: ${e.prov.join(", ")}</span></div>
      </div>
    `;
  }

  function semCardHtml(s, cls) {
    const statusCls = s.status === "active" ? "status-active" : "status-superseded";
    const isNew = state.lastAddedIds.has(`sem-${s.id}`) ? "is-new" : "";
    const fanTag = s.provE.length > 1 ? `<span class="mc-fan">1→${s.provE.length}</span>` : "";
    let relTag = "";
    if (s.replacedBy) {
      relTag = `<span class="mc-replace-tag" data-jump-sem="${s.replacedBy}">Replaced by ${s.replacedBy} ↗</span>`;
    } else if (s.replaces) {
      relTag = `<span class="mc-replace-tag" data-jump-sem="${s.replaces}">Replaces ${s.replaces}</span>`;
    }
    return `
      <button type="button" class="mem-card card-sem clickable ${statusCls} ${cls} ${isNew}" data-sem-id="${s.id}" data-card-id="sem-${s.id}">
        <div class="mc-top">
          <span class="mc-id">Fact (${s.id})</span>
          <span class="mc-top-right">${fanTag}<span class="mc-badge ${s.status}">${s.status}</span></span>
        </div>
        <div class="mc-key">${s.label}</div>
        <div class="mc-val">${s.value}</div>
        <div class="mc-prov">
          <span>Backed by: ${s.provE.join(", ")}</span>
          ${relTag}
        </div>
      </button>
    `;
  }

  function rejectedCardHtml() {
    return `
      <div class="mem-card card-sem status-rejected" data-card-id="sem-bad">
        <div class="mc-top"><span class="mc-id" style="color:var(--red)">Blocked Candidate</span><span class="mc-badge superseded">rejected</span></div>
        <div class="mc-key">Unverified · Missing Source</div>
        <div class="mc-val" style="font-size:13.5px">${state.rejectedTempCard.text}</div>
        <div class="mc-prov" style="color:var(--red)"><span>✕ No source turn found</span></div>
      </div>
    `;
  }

  function bindSemClicks(container) {
    container.querySelectorAll("[data-sem-id]").forEach(btn => {
      btn.addEventListener("click", evt => {
        stopPlayback();
        commitFinalFrameIfPending();
        const jump = evt.target.closest("[data-jump-sem]");
        const targetId = jump ? jump.dataset.jumpSem : btn.dataset.semId;
        state.tracedSemId = (!jump && state.tracedSemId === targetId) ? null : targetId;
        state.loggedTrajId = null;
        clearZoneLights();
        renderCards(true);
      });
    });
  }

  function renderCards(preserveScroll) {
    const prevScroll = preserveScroll
      ? { t: el.trajList.scrollTop, e: el.epList.scrollTop, s: el.semList.scrollTop }
      : { t: 0, e: 0, s: 0 };

    const load = computeContextLoad();
    el.ctxVal.textContent = load + "%";
    el.ctxBar.style.width = load + "%";
    const isHot = load >= 75;
    el.ctxBar.style.backgroundColor = isHot ? "var(--red)" : (state.mode === "incontext" ? "var(--orange)" : "var(--blue)");
    el.reasoner.classList.toggle("crowded", isHot);

    const chips = [`<span class="w-chip task">Current Task</span>`];
    if (state.mode === "incontext") {
      state.trajectories.slice(-3).forEach(t => chips.push(`<span class="w-chip coupled">Raw ${t.id}</span>`));
      state.semantic.slice(-2).forEach(s => chips.push(`<span class="w-chip coupled">Edit ${s.id}</span>`));
    } else {
      state.deltas.slice(-2).forEach(d => {
        const isSup = d.includes("superseded");
        chips.push(`<span class="w-chip delta ${isSup ? "sup" : ""}">Δ ${d}</span>`);
      });
    }
    el.workingSlots.innerHTML = chips.join("");

    el.deltaList.innerHTML = state.deltas.slice(-2).map(d => {
      const isSup = d.includes("superseded");
      return `<span class="delta-pill ${isSup ? "sup" : ""}">${d}</span>`;
    }).join("");
    el.commits.textContent = String(state.commits);
    el.rejects.textContent = String(state.rejects);

    const chain = getTraceChain(state.tracedSemId);
    const hasStaging = state.stagingTrajIds.length > 0 || state.stagingEpIds.length > 0;
    const tracing = !!chain || hasStaging;

    const trPinnedSet = new Set(chain ? chain.trajIds : state.stagingTrajIds);
    const epPinnedSet = new Set(chain ? chain.epIds : state.stagingEpIds);
    const semPinnedSet = new Set();
    if (chain) {
      semPinnedSet.add(chain.sem.id);
      if (chain.peerId) semPinnedSet.add(chain.peerId);
    }

    const revTrajs = state.trajectories.slice().reverse();
    const dockTrajs = trPinnedSet.size ? revTrajs.filter(t => trPinnedSet.has(t.id)) : [];
    const restTrajs = trPinnedSet.size ? revTrajs.filter(t => !trPinnedSet.has(t.id)) : revTrajs;
    el.trajDock.hidden = dockTrajs.length === 0;
    el.trajDock.innerHTML = dockTrajs.map(t => trajCardHtml(t, "traced")).join("");
    el.trajList.innerHTML = restTrajs.map(t => {
      const cls = t.id === state.loggedTrajId ? "logged" : (tracing ? "dimmed" : "");
      return trajCardHtml(t, cls);
    }).join("");
    el.trajDock.parentElement.classList.toggle("has-dock", !el.trajDock.hidden);

    const revEps = state.episodic.slice().reverse();
    const dockEps = epPinnedSet.size ? revEps.filter(e => epPinnedSet.has(e.id)) : [];
    const restEps = epPinnedSet.size ? revEps.filter(e => !epPinnedSet.has(e.id)) : revEps;
    el.epDock.hidden = dockEps.length === 0;
    el.epDock.innerHTML = dockEps.map(e => epCardHtml(e, "traced")).join("");
    el.epList.innerHTML = restEps.map(e => epCardHtml(e, tracing ? "dimmed" : "")).join("");
    el.epDock.parentElement.classList.toggle("has-dock", !el.epDock.hidden);

    const revSems = state.semantic.slice().reverse();
    const dockSemHtml = [];
    if (state.rejectedTempCard) dockSemHtml.push(rejectedCardHtml());
    if (chain) {
      revSems.filter(s => semPinnedSet.has(s.id)).forEach(s => {
        const cls = s.id === chain.sem.id ? "traced" : "traced-peer";
        dockSemHtml.push(semCardHtml(s, cls));
      });
    }
    const restSems = chain ? revSems.filter(s => !semPinnedSet.has(s.id)) : revSems;
    el.semDock.hidden = dockSemHtml.length === 0;
    el.semDock.innerHTML = dockSemHtml.join("");
    el.semList.innerHTML = restSems.map(s => semCardHtml(s, (tracing || state.rejectedTempCard) ? "dimmed" : "")).join("");
    el.semDock.parentElement.classList.toggle("has-dock", !el.semDock.hidden);

    state.lastAddedIds.clear();

    el.trajList.scrollTop = prevScroll.t;
    el.epList.scrollTop = prevScroll.e;
    el.semList.scrollTop = prevScroll.s;

    bindSemClicks(el.semDock);
    bindSemClicks(el.semList);
    syncBgBadge();
    syncWiresUntilSettled(380);
  }

  function cardAnchor(cardEl, stageRect) {
    if (!cardEl) return null;
    const r = cardEl.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return {
      left: r.left - stageRect.left,
      right: r.right - stageRect.left,
      top: r.top - stageRect.top,
      bottom: r.bottom - stageRect.top,
      cx: (r.left + r.right) / 2 - stageRect.left,
      y: (r.top + r.bottom) / 2 - stageRect.top
    };
  }

  function smoothWirePath(x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.abs(dx);
    if (Math.abs(dy) < 2 || dist < 18) {
      return `M${x1.toFixed(1)},${y1.toFixed(1)} L${x2.toFixed(1)},${y2.toFixed(1)}`;
    }
    const dir = dx > 0 ? 1 : -1;
    // 末端保留至少 8px 水平直线段，避免曲线在箭头处弯折，同时保持平滑贝塞尔弧度
    const startStub = Math.min(4, dist * 0.1);
    const endStub = Math.min(10, Math.max(8, dist * 0.16));
    const sx = x1 + dir * startStub;
    const ex = x2 - dir * endStub;
    const mx = (sx + ex) / 2;
    return `M${x1.toFixed(1)},${y1.toFixed(1)} H${sx.toFixed(1)} C${mx.toFixed(1)},${y1.toFixed(1)} ${mx.toFixed(1)},${y2.toFixed(1)} ${ex.toFixed(1)},${y2.toFixed(1)} H${x2.toFixed(1)}`;
  }

  function drawWires() {
    if (!el.wires || !el.stage) return;
    const sr = el.stage.getBoundingClientRect();
    if (sr.width === 0 || sr.height === 0) return;
    el.wires.setAttribute("viewBox", `0 0 ${sr.width} ${sr.height}`);

    let svg = `<defs>
      <marker id="pg-arrow-blue" viewBox="0 0 10 10" refX="7.8" refY="5" markerWidth="5.4" markerHeight="5.4" orient="auto">
        <path d="M0,1.2 L9,5 L0,8.8 L2.2,5 Z" fill="var(--blue)"/>
      </marker>
      <marker id="pg-arrow-green" viewBox="0 0 10 10" refX="7.8" refY="5" markerWidth="5.4" markerHeight="5.4" orient="auto">
        <path d="M0,1.2 L9,5 L0,8.8 L2.2,5 Z" fill="var(--green)"/>
      </marker>
      <marker id="pg-arrow-amber" viewBox="0 0 10 10" refX="7.8" refY="5" markerWidth="5.4" markerHeight="5.4" orient="auto">
        <path d="M0,1.2 L9,5 L0,8.8 L2.2,5 Z" fill="var(--amber)"/>
      </marker>
      <marker id="pg-arrow-red" viewBox="0 0 10 10" refX="7.8" refY="5" markerWidth="5.6" markerHeight="5.6" orient="auto">
        <path d="M0,1.2 L9,5 L0,8.8 L2.2,5 Z" fill="var(--red)"/>
      </marker>
    </defs>`;

    const chain = getTraceChain(state.tracedSemId);
    const activeEpIds = chain ? chain.epIds : state.stagingEpIds;

    // 1. Semantic (1) ──▶ Episodic (N)
    if (chain) {
      const cSem = cardAnchor(el.semDock.querySelector(`[data-card-id="sem-${chain.sem.id}"]`), sr);
      if (cSem) {
        let drewSemBranch = false;
        chain.epIds.forEach(eid => {
          const cEp = cardAnchor(el.epDock.querySelector(`[data-card-id="ep-${eid}"]`), sr);
          if (cEp) {
            drewSemBranch = true;
            svg += `<path class="wire-glow" stroke="var(--blue)" marker-end="url(#pg-arrow-blue)" d="${smoothWirePath(cSem.left, cSem.y, cEp.right + 4, cEp.y)}"/>`;
          }
        });
        if (drewSemBranch) {
          svg += `<circle cx="${cSem.left.toFixed(1)}" cy="${cSem.y.toFixed(1)}" r="3.8" fill="var(--blue)" stroke="var(--panel)" stroke-width="1.6"/>`;
        }
      }
    }

    // 2. Episodic (1) ──▶ Trajectory (M)
    activeEpIds.forEach(eid => {
      const epObj = state.episodic.find(x => x.id === eid);
      if (!epObj) return;
      const cEp = cardAnchor(el.epDock.querySelector(`[data-card-id="ep-${eid}"]`), sr);
      if (!cEp) return;
      let drewEpBranch = false;
      epObj.prov.forEach(tid => {
        const cTr = cardAnchor(el.trajDock.querySelector(`[data-card-id="traj-${tid}"]`), sr);
        if (cTr) {
          drewEpBranch = true;
          svg += `<path class="wire-glow" stroke="var(--green)" marker-end="url(#pg-arrow-green)" d="${smoothWirePath(cEp.left, cEp.y, cTr.right + 4, cTr.y)}"/>`;
        }
      });
      if (drewEpBranch) {
        svg += `<circle cx="${cEp.left.toFixed(1)}" cy="${cEp.y.toFixed(1)}" r="3.8" fill="var(--green)" stroke="var(--panel)" stroke-width="1.6"/>`;
      }
    });

    // 3. Superseded ──▶ Replacement smooth rounded rail in L3 right gutter
    if (chain && chain.peerId) {
      const oldId = chain.sem.replacedBy ? chain.sem.id : chain.peerId;
      const newId = chain.sem.replacedBy ? chain.peerId : chain.sem.id;
      const cOld = cardAnchor(el.semDock.querySelector(`[data-card-id="sem-${oldId}"]`), sr);
      const cNew = cardAnchor(el.semDock.querySelector(`[data-card-id="sem-${newId}"]`), sr);
      if (cOld && cNew) {
        const startX = cOld.right + 1;
        const endX = cNew.right + 4;
        const railX = Math.max(cOld.right, cNew.right) + 25;
        const dy = cNew.y - cOld.y;
        const dir = dy < 0 ? -1 : 1;
        const rad = Math.max(0, Math.min(10, railX - endX - 8, Math.abs(dy) / 2));
        const railD = `M${startX.toFixed(1)},${cOld.y.toFixed(1)} H${(railX - rad).toFixed(1)} Q${railX.toFixed(1)},${cOld.y.toFixed(1)} ${railX.toFixed(1)},${(cOld.y + dir * rad).toFixed(1)} V${(cNew.y - dir * rad).toFixed(1)} Q${railX.toFixed(1)},${cNew.y.toFixed(1)} ${(railX - rad).toFixed(1)},${cNew.y.toFixed(1)} H${endX.toFixed(1)}`;
        svg += `<path class="wire-replace" stroke="var(--amber)" marker-end="url(#pg-arrow-amber)" d="${railD}"/>`;
        svg += `<circle cx="${startX.toFixed(1)}" cy="${cOld.y.toFixed(1)}" r="3.6" fill="var(--amber)" stroke="var(--panel)" stroke-width="1.6"/>`;
      }
    }

    // 4. Live Runtime Loop Arrows:
    //    Step 1: User Input ──▶ Foreground Reasoner
    //    Step 2: Foreground Reasoner ──▶ Level 1 Trajectory
    //    Step 5 (fail): Deterministic Harness ──▶ Rejected Candidate
    //    Step 6: Deterministic Harness ──▶ Foreground Reasoner Working Memory
    if (activePulse && activePulse.kind === "input") {
      const cUser = cardAnchor(el.userZone, sr);
      const cReas = cardAnchor(el.reasoner, sr);
      if (cUser && cReas) {
        const y = (cUser.y + cReas.y) / 2;
        svg += `<path class="wire-short" stroke="var(--blue)" marker-end="url(#pg-arrow-blue)" d="M${cUser.right.toFixed(1)},${y.toFixed(1)} H${(cReas.left - 3).toFixed(1)}"/>`;
        svg += `<circle cx="${cUser.right.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="var(--blue)" stroke="var(--panel)" stroke-width="1.6"/>`;
      }
    } else if (activePulse && activePulse.kind === "record") {
      const cReas = cardAnchor(el.reasoner, sr);
      const cMem = cardAnchor(el.memorizer, sr);
      const cColTraj = cardAnchor(el.colTraj, sr);
      const dockNode = el.trajDock.querySelector(`[data-card-id="traj-${activePulse.targetId}"]`);
      const listNode = !dockNode ? el.trajList.querySelector(`[data-card-id="traj-${activePulse.targetId}"]`) : null;
      let targetNode = dockNode || listNode || el.colTraj;
      let cTr = cardAnchor(targetNode, sr);
      if (listNode && cTr) {
        const cList = cardAnchor(el.trajList, sr);
        if (cList && (cTr.y < cList.top + 8 || cTr.y > cList.bottom - 8)) {
          cTr = null;
        }
      }
      if (cReas && cMem && cColTraj && cTr) {
        // 沿顶栏与 Memorizer 之间的水平空白缝及 Memorizer 左侧空白走廊走线，避免遮挡任何文字与置顶卡片
        const sx = cReas.left + 32;
        const sy = cReas.bottom + 1;
        const gapY = (cReas.bottom + cMem.top) / 2;
        const railX = (cMem.left + cColTraj.left) / 2;
        const ex = cTr.left - 4;
        const ey = cTr.y;
        if (sx > railX + 20 && cMem.top > cReas.bottom + 4) {
          const r1 = Math.max(0, Math.min(6, gapY - sy));
          const r2 = Math.max(0, Math.min(10, (sx - railX - r1) / 2, (ey - gapY) / 2));
          const r3 = Math.max(0, Math.min(10, ex - railX - 8, (ey - gapY - r2) / 2));
          const d = [
            `M${sx.toFixed(1)},${sy.toFixed(1)}`,
            `V${(gapY - r1).toFixed(1)}`,
            `Q${sx.toFixed(1)},${gapY.toFixed(1)} ${(sx - r1).toFixed(1)},${gapY.toFixed(1)}`,
            `H${(railX + r2).toFixed(1)}`,
            `Q${railX.toFixed(1)},${gapY.toFixed(1)} ${railX.toFixed(1)},${(gapY + r2).toFixed(1)}`,
            `V${(ey - r3).toFixed(1)}`,
            `Q${railX.toFixed(1)},${ey.toFixed(1)} ${(railX + r3).toFixed(1)},${ey.toFixed(1)}`,
            `H${ex.toFixed(1)}`
          ].join(" ");
          svg += `<path class="wire-glow" stroke="var(--blue)" marker-end="url(#pg-arrow-blue)" d="${d}"/>`;
          svg += `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="3.8" fill="var(--blue)" stroke="var(--panel)" stroke-width="1.6"/>`;
        } else {
          const fbSx = Math.max(cReas.left + 28, Math.min(cReas.right - 28, cTr.cx));
          const fbEy = cTr.top - 4;
          const my = (sy + fbEy) / 2;
          const d = `M${fbSx.toFixed(1)},${sy.toFixed(1)} C${fbSx.toFixed(1)},${my.toFixed(1)} ${cTr.cx.toFixed(1)},${my.toFixed(1)} ${cTr.cx.toFixed(1)},${fbEy.toFixed(1)}`;
          svg += `<path class="wire-glow" stroke="var(--blue)" marker-end="url(#pg-arrow-blue)" d="${d}"/>`;
          svg += `<circle cx="${fbSx.toFixed(1)}" cy="${sy.toFixed(1)}" r="3.8" fill="var(--blue)" stroke="var(--panel)" stroke-width="1.6"/>`;
        }
      }
    } else if (activePulse && activePulse.kind === "sync") {
      const cHar = cardAnchor(el.harness, sr);
      const cReas = cardAnchor(el.reasoner, sr);
      const cDelta = cardAnchor(el.deltaBox, sr);
      const cWork = cardAnchor(el.workingSlots, sr);
      if (cHar && cReas) {
        const y = (cDelta && cWork) ? (cDelta.y + cWork.y) / 2 : (cHar.bottom - 30);
        svg += `<path class="wire-short" stroke="var(--green)" marker-end="url(#pg-arrow-green)" d="M${cHar.left.toFixed(1)},${y.toFixed(1)} H${(cReas.right + 3).toFixed(1)}"/>`;
        svg += `<circle cx="${cHar.left.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="var(--green)" stroke="var(--panel)" stroke-width="1.6"/>`;
      }
    } else if (activePulse && activePulse.kind === "reject") {
      const cHarZone = cardAnchor(el.harness, sr);
      const cMem = cardAnchor(el.memorizer, sr);
      const cColSem = cardAnchor(el.colSem, sr);
      const cBad = cardAnchor(el.semDock.querySelector(`[data-card-id="sem-bad"]`), sr);
      if (cHarZone && cMem && cColSem && cBad) {
        // 镜像走线：沿水平空白缝及 Memorizer 右侧空白走廊指向被拒绝的候选卡片右侧
        const sx = cHarZone.right - 32;
        const sy = cHarZone.bottom + 1;
        const gapY = (cHarZone.bottom + cMem.top) / 2;
        const railX = (cColSem.right + cMem.right) / 2;
        const ex = cBad.right + 4;
        const ey = cBad.y;
        if (railX > sx + 12 && cMem.top > cHarZone.bottom + 4) {
          const r1 = Math.max(0, Math.min(6, gapY - sy));
          const r2 = Math.max(0, Math.min(10, (railX - sx - r1) / 2, (ey - gapY) / 2));
          const r3 = Math.max(0, Math.min(10, railX - ex - 8, (ey - gapY - r2) / 2));
          const rejectD = [
            `M${sx.toFixed(1)},${sy.toFixed(1)}`,
            `V${(gapY - r1).toFixed(1)}`,
            `Q${sx.toFixed(1)},${gapY.toFixed(1)} ${(sx + r1).toFixed(1)},${gapY.toFixed(1)}`,
            `H${(railX - r2).toFixed(1)}`,
            `Q${railX.toFixed(1)},${gapY.toFixed(1)} ${railX.toFixed(1)},${(gapY + r2).toFixed(1)}`,
            `V${(ey - r3).toFixed(1)}`,
            `Q${railX.toFixed(1)},${ey.toFixed(1)} ${(railX - r3).toFixed(1)},${ey.toFixed(1)}`,
            `H${ex.toFixed(1)}`
          ].join(" ");
          svg += `<path class="wire-glow" stroke="var(--red)" marker-end="url(#pg-arrow-red)" d="${rejectD}"/>`;
          svg += `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="3.8" fill="var(--red)" stroke="var(--panel)" stroke-width="1.6"/>`;
        } else {
          const fbSx = Math.max(cHarZone.left + 28, Math.min(cHarZone.right - 28, cBad.cx));
          const fbEy = cBad.top - 4;
          const my = (sy + fbEy) / 2;
          const rejectD = `M${fbSx.toFixed(1)},${sy.toFixed(1)} C${fbSx.toFixed(1)},${my.toFixed(1)} ${cBad.cx.toFixed(1)},${my.toFixed(1)} ${cBad.cx.toFixed(1)},${fbEy.toFixed(1)}`;
          svg += `<path class="wire-glow" stroke="var(--red)" marker-end="url(#pg-arrow-red)" d="${rejectD}"/>`;
          svg += `<circle cx="${fbSx.toFixed(1)}" cy="${sy.toFixed(1)}" r="3.8" fill="var(--red)" stroke="var(--panel)" stroke-width="1.6"/>`;
        }
      }
    }

    el.wires.innerHTML = svg;
  }

  // Operation 1: Add memory (Complete 6-step plain-English flow)
  function startAddMemory(keepTour) {
    if (!keepTour) tourLoopActive = false;
    clearPlayTimer();
    commitFinalFrameIfPending();
    const base = cloneSnapshot(currentSnapshot());

    let spec;
    if (state.eventIdx < S.eventQueue.length) {
      spec = S.eventQueue[state.eventIdx];
      state.eventIdx += 1;
    } else {
      state.extraCycle += 1;
      const n = state.extraCycle;
      const activeSem = base.semantic.slice().reverse().find(s => s.status === "active");
      if (activeSem && n % 2 === 1) {
        spec = {
          kind: "consolidate",
          key: activeSem.key,
          trajs: [{ text: `Confirmed ${activeSem.label.toLowerCase()} remains ${activeSem.value} (note #${n}).`, reply: `Confirmed ${activeSem.value} stays active.` }],
          epText: `Reconfirmed ${activeSem.label}: ${activeSem.value}`,
          semLabel: activeSem.label,
          semValue: activeSem.value
        };
      } else {
        spec = {
          kind: "new",
          key: `note_${n}`,
          trajs: [
            { text: `Bookmark milestone #${n} for the quarterly report.`, reply: `Saved milestone #${n} for the report.` },
            { text: `Attach benchmark table #${n} to the appendix.`, reply: `Linked table #${n} to the appendix.` }
          ],
          epText: `Logged milestone & appendix table #${n}`,
          semLabel: `Project Note #${n}`,
          semValue: `Report milestone & table #${n}`
        };
      }
    }

    const newTrajs = spec.trajs.map(t => {
      const meta = allocT();
      return { id: meta.id, role: meta.role, num: meta.num, text: t.text, reply: t.reply };
    });
    const newEp = { id: allocE(), text: spec.epText, prov: newTrajs.map(t => t.id) };

    const f2 = cloneSnapshot(base);
    newTrajs.forEach(t => f2.trajectories.push(t));

    const f3 = cloneSnapshot(f2);
    f3.episodic.push(newEp);

    const f4 = cloneSnapshot(f3);
    const existing = spec.kind === "consolidate"
      ? f4.semantic.slice().reverse().find(s => s.key === spec.key && s.status === "active")
      : null;

    let targetId, targetLabel, targetValue;
    let isConsolidate = false;
    let fanCount = 1;
    if (existing) {
      existing.provE.push(newEp.id);
      existing.value = spec.semValue;
      targetId = existing.id;
      targetLabel = existing.label;
      targetValue = existing.value;
      isConsolidate = true;
      fanCount = existing.provE.length;
    } else {
      const created = {
        id: allocS(),
        key: spec.key,
        label: spec.semLabel,
        value: spec.semValue,
        status: "active",
        provE: [newEp.id]
      };
      f4.semantic.push(created);
      targetId = created.id;
      targetLabel = created.label;
      targetValue = created.value;
    }

    const f5 = cloneSnapshot(f4);
    f5.commits += 1;

    const f6 = cloneSnapshot(f5);
    f6.deltas = [isConsolidate ? `${targetId} [+${newEp.id}]` : `${targetId} [active]`];

    const tList = newTrajs.map(t => t.id);
    const leadTurn = newTrajs[newTrajs.length - 1];
    const uMsg = `"${leadTurn.text}"`;
    const turnTag = newTrajs.length > 1 ? `Turn #${newTrajs[0].num}–${leadTurn.num}` : `Turn #${leadTurn.num}`;
    const fgStep1Html = formatReplyHtml(leadTurn.reply, "· answered immediately");
    const fgLoggedHtml = formatReplyHtml(leadTurn.reply, `· recorded as ${tList.join(", ")}`);

    timeline = [
      {
        step: 1, mode: "active", snap: base, userText: uMsg, turnTag, fgHtml: fgStep1Html,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: null,
        zone: "reasoner", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: "Step 1/6 · Foreground Reply", pulse: "input", blocked: false,
        bgCaption: `Step 1 · User sends a message and Foreground Reasoner replies immediately`
      },
      {
        step: 2, mode: "active", snap: f2, userText: uMsg, turnTag, fgHtml: fgLoggedHtml, addedIds: tList.map(id => `traj-${id}`),
        stagingTrajIds: tList, stagingEpIds: [], tracedSemId: null,
        zone: "traj", zoneCls: "stage-lit", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: `Step 2/6 · Recorded ${tList.join(", ")}`, pulse: "record", pulseTarget: leadTurn.id, blocked: true,
        bgCaption: `Step 2 · Harness logs the conversation turn into Level 1 Trajectory (${tList.join(", ")})`
      },
      {
        step: 3, mode: "active", snap: f3, userText: uMsg, turnTag, fgHtml: fgLoggedHtml, addedIds: [`ep-${newEp.id}`],
        stagingTrajIds: tList, stagingEpIds: [newEp.id], tracedSemId: null,
        zone: "ep", zoneCls: "stage-lit-green", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: `Step 3/6 · Episodic ${newEp.id}`, pulse: null, blocked: true,
        bgCaption: `Step 3 · Background Memorizer summarizes ${tList.join(", ")} into append-only event ${newEp.id}`
      },
      {
        step: 4, mode: "active", snap: f4, userText: uMsg, turnTag, fgHtml: fgLoggedHtml, addedIds: isConsolidate ? [] : [`sem-${targetId}`],
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: targetId,
        zone: "sem", zoneCls: "stage-lit", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: `Step 4/6 · Semantic ${targetId}`, pulse: null, blocked: true,
        bgCaption: isConsolidate
          ? `Step 4 · Background Memorizer links ${newEp.id} into ${targetId} (${fanCount} supporting events)`
          : `Step 4 · Background Memorizer extracts semantic fact ${targetId} (${targetLabel}: ${targetValue})`
      },
      {
        step: 5, mode: "active", snap: f5, userText: uMsg, turnTag, fgHtml: fgLoggedHtml,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: targetId,
        zone: null, gateOk: true, gateMsg: `Verified: ${targetId} ← ${newEp.id}`, flash: "gate-green",
        bgStatus: "Step 5/6 · Verified", pulse: null, blocked: true,
        bgCaption: `Step 5 · Harness verifies every source link for ${targetId} and commits the update`
      },
      {
        step: 6, mode: "all-done", snap: f6, userText: uMsg, turnTag, fgHtml: fgLoggedHtml,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: targetId,
        zone: null, gateOk: true, gateMsg: `Verified: ${targetId} ← ${newEp.id}`, flash: "delta-green",
        bgStatus: `Synchronized ${targetId}`, pulse: "sync", blocked: false,
        bgCaption: `Step 6 · Harness sends only the changed semantic entry (${targetId}) back to Working Memory`
      }
    ];

    applyTimelineFrame(0, false);
    playFromCurrentStep();
  }

  // Operation 2: Revise memory status
  function startReviseStatus(keepTour) {
    if (!keepTour) tourLoopActive = false;
    clearPlayTimer();
    commitFinalFrameIfPending();
    const base = cloneSnapshot(currentSnapshot());
    const activeEntries = base.semantic.filter(s => s.status === "active");
    if (activeEntries.length === 0) return;

    let chosenRev = null;
    let prevRef = null;
    for (const rev of S.revisions) {
      const match = activeEntries.slice().reverse().find(s => s.key === rev.key && s.value !== rev.semValue);
      if (match) { chosenRev = rev; prevRef = match; break; }
    }
    if (!chosenRev) {
      prevRef = activeEntries.slice().reverse().find(s => s.key === "meeting") || activeEntries[activeEntries.length - 1];
      const nextVal = prevRef.value === "2:00 PM" ? "4:30 PM" : "2:00 PM";
      chosenRev = {
        key: prevRef.key,
        trajs: [
          { text: `Update ${prevRef.label.toLowerCase()} to ${nextVal}.`, reply: `Updated ${prevRef.label.toLowerCase()} to ${nextVal}.` },
          { text: `Confirm ${nextVal} across all recurring slots.`, reply: `Applied ${nextVal} to recurring slots.` }
        ],
        eps: [
          { text: `Updated ${prevRef.label} to ${nextVal}`, trajIdx: [0] },
          { text: `Confirmed ${nextVal} for recurring slots`, trajIdx: [1] }
        ],
        semLabel: prevRef.label,
        semValue: nextVal
      };
    }

    const newTrajs = chosenRev.trajs.map(t => {
      const meta = allocT();
      return { id: meta.id, role: meta.role, num: meta.num, text: t.text, reply: t.reply };
    });
    const newEps = chosenRev.eps.map(e => ({
      id: allocE(),
      text: e.text,
      prov: e.trajIdx.map(i => newTrajs[i].id)
    }));
    const newSemId = allocS();
    const tList = newTrajs.map(t => t.id);
    const eList = newEps.map(e => e.id);
    const leadTurn = newTrajs[newTrajs.length - 1];
    const uMsg = `"${leadTurn.text}"`;
    const turnTag = newTrajs.length > 1 ? `Turn #${newTrajs[0].num}–${leadTurn.num}` : `Turn #${leadTurn.num}`;
    const fgStep1Html = formatReplyHtml(leadTurn.reply, "· answered immediately");
    const fgLoggedHtml = formatReplyHtml(leadTurn.reply, `· recorded as ${tList.join(", ")}`);

    const f2 = cloneSnapshot(base);
    newTrajs.forEach(t => f2.trajectories.push(t));

    const f3 = cloneSnapshot(f2);
    newEps.forEach(e => f3.episodic.push(e));

    const f4 = cloneSnapshot(f3);
    const prevInF4 = f4.semantic.find(s => s.id === prevRef.id);
    if (prevInF4) {
      prevInF4.status = "superseded";
      prevInF4.replacedBy = newSemId;
    }
    f4.semantic.push({
      id: newSemId,
      key: chosenRev.key,
      label: chosenRev.semLabel,
      value: chosenRev.semValue,
      status: "active",
      replaces: prevRef.id,
      provE: [...eList]
    });

    const f5 = cloneSnapshot(f4);
    f5.commits += 1;

    const f6 = cloneSnapshot(f5);
    f6.deltas = [`${prevRef.id} [superseded]`, `${newSemId} [active]`];

    timeline = [
      {
        step: 1, mode: "active", snap: base, userText: uMsg, turnTag, fgHtml: fgStep1Html,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: prevRef.id,
        zone: "reasoner", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: "Step 1/6 · Foreground Reply", pulse: "input", blocked: false,
        bgCaption: `Step 1 · User updates a preference and Foreground Reasoner replies immediately`
      },
      {
        step: 2, mode: "active", snap: f2, userText: uMsg, turnTag, fgHtml: fgLoggedHtml, addedIds: tList.map(id => `traj-${id}`),
        stagingTrajIds: tList, stagingEpIds: [], tracedSemId: null,
        zone: "traj", zoneCls: "stage-lit", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: `Step 2/6 · Recorded ${tList.join(", ")}`, pulse: "record", pulseTarget: leadTurn.id, blocked: true,
        bgCaption: `Step 2 · Harness appends the new turns (${tList.join(", ")}) to Level 1 Trajectory`
      },
      {
        step: 3, mode: "active", snap: f3, userText: uMsg, turnTag, fgHtml: fgLoggedHtml, addedIds: eList.map(id => `ep-${id}`),
        stagingTrajIds: tList, stagingEpIds: eList, tracedSemId: null,
        zone: "ep", zoneCls: "stage-lit-green", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: `Step 3/6 · Episodic ${eList.join(", ")}`, pulse: null, blocked: true,
        bgCaption: `Step 3 · Background Memorizer appends ${eList.join(", ")} to append-only Episodic Memory`
      },
      {
        step: 4, mode: "active", snap: f4, userText: uMsg, turnTag, fgHtml: fgLoggedHtml, addedIds: [`sem-${newSemId}`],
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: newSemId,
        zone: "sem", zoneCls: "stage-lit", gateOk: true, gateMsg: "Provenance verified",
        bgStatus: `Step 4/6 · ${prevRef.id} → ${newSemId}`, pulse: null, blocked: true,
        bgCaption: `Step 4 · Revise memory status: ${prevRef.id} marked superseded, ${newSemId} added as active`
      },
      {
        step: 5, mode: "active", snap: f5, userText: uMsg, turnTag, fgHtml: fgLoggedHtml,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: newSemId,
        zone: null, gateOk: true, gateMsg: `Verified: ${prevRef.id} → ${newSemId}`, flash: "gate-green",
        bgStatus: "Step 5/6 · Verified", pulse: null, blocked: true,
        bgCaption: `Step 5 · Harness verifies the status revision and all source pointers`
      },
      {
        step: 6, mode: "all-done", snap: f6, userText: uMsg, turnTag, fgHtml: fgLoggedHtml,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: newSemId,
        zone: null, gateOk: true, gateMsg: `Verified: ${prevRef.id} → ${newSemId}`, flash: "delta-green",
        bgStatus: `Replaced ${prevRef.id} → ${newSemId}`, pulse: "sync", blocked: false,
        bgCaption: `Step 6 · Harness synchronizes ${prevRef.id} [superseded] & ${newSemId} [active] to Working Memory`
      }
    ];

    applyTimelineFrame(0, false);
    playFromCurrentStep();
  }

  // Operation 3: Reasoner Query (User asks → Reasoner retrieves active Semantic fact & answers → Logged to Trajectory)
  function startReasonerQuery(keepTour) {
    const midBg = timelineIdx < timeline.length - 1;
    const frame = timeline[timelineIdx];
    if (state.mode === "sync" && midBg && frame && frame.blocked) {
      syncForegroundState(frame, null, null, `<span><strong style="color:var(--amber)">Blocked by ARM-Sync:</strong> Foreground Reasoner waits for pending memory updates to commit before answering.</span>`);
      return;
    }

    const preserveAsyncRun = !keepTour && state.mode === "arm" && midBg && !!playTimer;
    if (!preserveAsyncRun && !keepTour) {
      tourLoopActive = false;
      clearPlayTimer();
      commitFinalFrameIfPending();
      syncAutoBtnUI();
    }

    const activeEntries = state.semantic.filter(s => s.status === "active");
    if (activeEntries.length === 0) return;

    const target = activeEntries[state.queryCursor % activeEntries.length];
    state.queryCursor += 1;
    const question = S.questionByKey[target.key] || `What is the latest status of ${target.label}?`;
    const load = computeContextLoad();

    if (state.mode === "incontext" && load >= 75) {
      syncForegroundState(frame, `"${question}"`, "Query", formatReplyHtml("Evidence crowded out in Working Memory", `· Reasoning–Memory Context Competition (${load}%)`));
      if (tourLoopActive && !preserveAsyncRun) playFromCurrentStep();
      return;
    }

    const chain = getTraceChain(target.id);
    const tMeta = allocT();
    const newTraj = { id: tMeta.id, role: tMeta.role, text: question, reply: `${target.value} (via ${target.id})` };
    state.trajectories.push(newTraj);
    state.lastAddedIds.add(`traj-${newTraj.id}`);
    state.loggedTrajId = newTraj.id;
    if (preserveAsyncRun) {
      for (let k = timelineIdx; k < timeline.length; k += 1) {
        if (!timeline[k].snap.trajectories.some(x => x.id === newTraj.id)) {
          timeline[k].snap.trajectories.push({ ...newTraj });
        }
      }
    } else if (timeline.length > 0 && timeline[timelineIdx]) {
      if (!timeline[timelineIdx].snap.trajectories.some(x => x.id === newTraj.id)) {
        timeline[timelineIdx].snap.trajectories.push({ ...newTraj });
      }
    }

    const asyncNote = preserveAsyncRun
      ? `· answered asynchronously while Memorizer runs Step ${frame.step} · logged ${newTraj.id}`
      : `· verified via ${target.id} → ${chain.epIds.join(", ")} → ${chain.trajIds.join(", ")} · logged ${newTraj.id}`;
    holdQueryUntil = preserveAsyncRun ? performance.now() + 2400 : 0;
    syncForegroundState(frame, `"${question}"`, `Turn #${tMeta.num}`, formatReplyHtml(target.value, asyncNote));

    if (!preserveAsyncRun) {
      state.tracedSemId = target.id;
      lightStageZone("reasoner");
      if (el.bgLog) el.bgLog.textContent = `Reasoner retrieved ${target.id} and Harness logged ${newTraj.id} into Level 1 Trajectory`;
      if (el.narrator && el.narratorText) {
        el.narrator.classList.remove("is-error");
        const isZh = window.getArmLang && window.getArmLang() === "zh";
        el.narratorText.textContent = isZh
          ? `Reasoner 命中 ${target.id}，已沿 ${chain.epIds.join(", ")} → ${chain.trajIds.join(", ")} 回溯出处。`
          : `Reasoner answered via ${target.id} — traced back to ${chain.epIds.join(", ")} → ${chain.trajIds.join(", ")}.`;
      }
      renderCards(true);
      el.trajList.scrollTop = 0;
      triggerPulse("record", newTraj.id, 1500);
      if (tourLoopActive) playFromCurrentStep();
    } else {
      renderCards(true);
      el.trajList.scrollTop = 0;
      triggerPulse("record", newTraj.id, 1100);
    }
  }

  // Operation 4: Invalid Candidate (Propose -> Reject & Return Error -> Regenerate & Verify)
  function startInvalidCandidate(keepTour) {
    if (!keepTour) tourLoopActive = false;
    clearPlayTimer();
    commitFinalFrameIfPending();
    const base = cloneSnapshot(currentSnapshot());
    const rejectedSnap = cloneSnapshot(base);
    rejectedSnap.rejects += 1;

    const latestTraj = base.trajectories[base.trajectories.length - 1];
    const uMsg = latestTraj ? `"${latestTraj.text}"` : "";
    const turnTag = latestTraj ? latestTraj.role : "Turn";
    const fgHtml = latestTraj
      ? formatReplyHtml(latestTraj.reply, "· Foreground Reasoner unaffected")
      : "";

    const regenSem = base.semantic.slice().reverse().find(s => s.status === "active");
    const regenId = regenSem ? regenSem.id : null;

    timeline = [
      {
        step: 4, mode: "active", snap: cloneSnapshot(base), userText: uMsg, turnTag, fgHtml,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: null,
        rejectedTempCard: { text: "Meeting moved to Sunday 6:00 AM" },
        zone: "sem", zoneCls: "stage-lit-red", gateOk: true, gateMsg: "Verifying provenance…",
        bgStatus: "Step 4/6 · Candidate Proposed", pulse: null, blocked: false,
        bgCaption: "Step 4 · Background Memorizer proposes a semantic fact with no supporting trajectory"
      },
      {
        step: 5, mode: "fail", snap: cloneSnapshot(rejectedSnap), userText: uMsg, turnTag, fgHtml,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: null,
        rejectedTempCard: { text: "Meeting moved to Sunday 6:00 AM" },
        zone: "sem", zoneCls: "stage-lit-red", gateOk: false, gateMsg: "Rejected: missing prov(τ)",
        flash: "gate-red", shake: true,
        bgStatus: "Step 5/6 · Verification Failed", pulse: "reject", blocked: false,
        bgCaption: "Step 5 · Harness discards the invalid candidate and returns validation errors for regeneration"
      },
      {
        step: 6, mode: "all-done", snap: cloneSnapshot(rejectedSnap), userText: uMsg, turnTag, fgHtml,
        stagingTrajIds: [], stagingEpIds: [], tracedSemId: regenId,
        rejectedTempCard: null,
        zone: null, gateOk: true, gateMsg: "Verified · state preserved", flash: "gate-green",
        bgStatus: "Idle · Ready", pulse: null, blocked: false,
        bgCaption: "Regeneration verified · Unverified fact never entered Semantic Memory or Working Memory"
      }
    ];

    applyTimelineFrame(0, false);
    playFromCurrentStep();
  }

  function runNextTourOperation() {
    const ops = [
      () => startAddMemory(true),
      () => startAddMemory(true),
      () => startReviseStatus(true),
      () => startReasonerQuery(true),
      () => startInvalidCandidate(true)
    ];
    const op = ops[tourCursor % ops.length];
    tourCursor += 1;
    op();
  }

  function toggleAutoPlay() {
    if (tourLoopActive || playTimer) {
      stopPlayback();
      return;
    }
    tourLoopActive = true;
    syncAutoBtnUI();
    if (timelineIdx < timeline.length - 1) {
      playFromCurrentStep();
    } else {
      runNextTourOperation();
    }
  }

  function resetAll() {
    stopPlayback();
    tourCursor = 0;
    holdQueryUntil = 0;
    state = makeInitialState();
    timeline = buildInitialTimeline();
    applyTimelineFrame(timeline.length - 1, true);
  }

  el.pipeSteps.forEach(btn => {
    btn.addEventListener("click", () => {
      if (!timeline.length) return;
      stopPlayback();
      const targetStep = Number(btn.dataset.pstep);
      let idx = timeline.findIndex(f => f.step === targetStep);
      if (idx === -1) {
        idx = targetStep < timeline[0].step ? 0 : timeline.length - 1;
      }
      applyTimelineFrame(idx, false);
    });
  });

  el.stepPrev?.addEventListener("click", () => {
    if (timelineIdx <= 0) return;
    stopPlayback();
    applyTimelineFrame(timelineIdx - 1, false);
  });

  el.stepNext?.addEventListener("click", () => {
    if (timelineIdx >= timeline.length - 1) return;
    stopPlayback();
    applyTimelineFrame(timelineIdx + 1, false);
  });

  el.bgBadge.addEventListener("click", () => {
    if (!state.tracedSemId) return;
    stopPlayback();
    commitFinalFrameIfPending();
    state.tracedSemId = null;
    state.loggedTrajId = null;
    clearZoneLights();
    renderCards(true);
  });

  el.actQuery.addEventListener("click", () => startReasonerQuery(false));
  el.actAdd.addEventListener("click", () => startAddMemory(false));
  el.actUpdate.addEventListener("click", () => startReviseStatus(false));
  el.actFault.addEventListener("click", () => startInvalidCandidate(false));
  el.resetBtn.addEventListener("click", resetAll);
  el.autoBtn.addEventListener("click", toggleAutoPlay);

  const modeSwitchHost = document.querySelector("#pg-root .mode-switch");
  el.modeBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      stopPlayback();
      state.mode = btn.dataset.mode;
      root.dataset.mode = state.mode;
      if (modeSwitchHost) modeSwitchHost.dataset.activeMode = state.mode;
      el.modeBtns.forEach(b => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", String(on));
      });
      if (window.syncAllSlidingControls) window.syncAllSlidingControls();
      const frame = timeline[timelineIdx];
      syncForegroundState(frame, null, null, null);
      renderCards(true);
    });
  });

  window.addEventListener("langchange", () => {
    const frame = timeline[timelineIdx];
    if (frame && el.narratorText) el.narratorText.textContent = formatNarrator(frame);
  });
  window.addEventListener("resize", () => drawWires());
  el.trajList.addEventListener("scroll", () => drawWires());
  renderLayerFooter();
  state = makeInitialState();
  timeline = buildInitialTimeline();
  applyTimelineFrame(timeline.length - 1, true);
  syncAutoBtnUI();
})();
