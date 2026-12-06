"use strict";

(function () {
  const D = window.ARM_DATA;
  if (!D) return;

  const tooltip = document.getElementById("chart-tooltip");
  function showTip(evt, html) {
    if (!tooltip) return;
    tooltip.innerHTML = html;
    tooltip.hidden = false;
    const pad = 14;
    const rect = tooltip.getBoundingClientRect();
    let x = evt.clientX + 14;
    let y = evt.clientY - rect.height - 12;
    if (x + rect.width > window.innerWidth - pad) x = evt.clientX - rect.width - 14;
    if (y < pad) y = evt.clientY + 18;
    tooltip.style.left = Math.max(pad, x) + "px";
    tooltip.style.top = Math.max(pad, y) + "px";
  }
  function hideTip() {
    if (tooltip) tooltip.hidden = true;
  }
  function cvar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function fmtNum(n) {
    return n == null ? "—" : n.toLocaleString("en-US");
  }
  function ic(name, cls) {
    return `<i data-lucide="${name}" class="ic ${cls || "sm"}"></i>`;
  }
  function hydrateIcons() {
    if (window.refreshIcons) window.refreshIcons();
  }
  function animateStage(el, forceReplay) {
    if (window.prepareStageMotion) window.prepareStageMotion(el, !!forceReplay);
    else if (el) el.classList.add("is-animated");
  }

  // =========================================================================
  // 1. FIGURE 1: TEASER CHART (Animated Line Draw + Pop Markers + Glass Callouts)
  // =========================================================================
  const teaserVisible = { "ARM": true, "Full-Context": true, "In-Context": true };

  function renderTeaserChart(forceReplay) {
    const host = document.getElementById("teaser-chart");
    if (!host) return;
    const W = 920, H = 370;
    const m = { t: 28, r: 36, b: 54, l: 64 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;

    const minLog = Math.log10(20000);
    const maxLog = Math.log10(580000);
    const xOf = tok => m.l + ((Math.log10(tok) - minLog) / (maxLog - minLog)) * iw;
    const yOf = acc => m.t + ((88 - acc) / (88 - 32)) * ih;

    const ticksX = [25000, 50000, 100000, 200000, 500000];
    const ticksY = [40, 50, 60, 70, 80];
    const seriesSpec = [
      { key: "Full-Context", color: cvar("--orange"), label: "Full-Context", marker: "circle", delay: 0 },
      { key: "In-Context", color: cvar("--teal"), label: "In-Context Memory Management", marker: "square", delay: 110 },
      { key: "ARM", color: cvar("--blue"), label: "ARM (Ours)", marker: "triangle", delay: 220 }
    ];

    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Figure 1: Accuracy versus cumulative total tokens across H5 to H100.">
      <defs>
        <marker id="arrow-red" viewBox="0 0 10 10" refX="7.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
          <path d="M0,1 L9,5 L0,9 L2.2,5 Z" fill="var(--red)"/>
        </marker>
        <marker id="arrow-teal" viewBox="0 0 10 10" refX="7.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
          <path d="M0,1 L9,5 L0,9 L2.2,5 Z" fill="var(--teal)"/>
        </marker>
      </defs>`;

    ticksY.forEach(yv => {
      const y = yOf(yv);
      svg += `<line x1="${m.l}" y1="${y}" x2="${W - m.r}" y2="${y}" stroke="var(--line)" stroke-dasharray="4 5"/>`;
      svg += `<text x="${m.l - 12}" y="${y + 5}" text-anchor="end" fill="var(--ink-3)" font-size="13" font-family="var(--mono)">${yv}%</text>`;
    });
    ticksX.forEach(xv => {
      const x = xOf(xv);
      svg += `<line x1="${x}" y1="${m.t}" x2="${x}" y2="${H - m.b}" stroke="var(--line)" stroke-dasharray="4 5"/>`;
      svg += `<text x="${x}" y="${H - m.b + 23}" text-anchor="middle" fill="var(--ink-3)" font-size="13" font-family="var(--mono)">${xv / 1000}k</text>`;
    });

    svg += `<line x1="${m.l}" y1="${H - m.b}" x2="${W - m.r}" y2="${H - m.b}" stroke="var(--line-2)" stroke-width="1.5"/>`;
    svg += `<line x1="${m.l}" y1="${m.t}" x2="${m.l}" y2="${H - m.b}" stroke="var(--line-2)" stroke-width="1.5"/>`;
    svg += `<text x="${m.l + iw / 2}" y="${H - 8}" text-anchor="middle" fill="var(--ink-2)" font-size="13.5" font-weight="650">Total tokens (log scale)</text>`;
    svg += `<text transform="translate(18, ${m.t + ih / 2}) rotate(-90)" text-anchor="middle" fill="var(--ink-2)" font-size="13.5" font-weight="650">LLM-as-a-Judge accuracy (%)</text>`;

    // Curved arrows remain hidden until lines finish, avoiding floating arrowheads at t=0
    if (teaserVisible["Full-Context"]) {
      svg += `<path pathLength="100" class="arrow-draw" style="--d:580ms" d="M845,76 Q872,148 806,214" fill="none" stroke="var(--red)" stroke-width="2.2" stroke-linecap="round" marker-end="url(#arrow-red)"/>`;
    }
    if (teaserVisible["In-Context"]) {
      svg += `<path pathLength="100" class="arrow-draw" style="--d:620ms" d="M388,236 Q460,234 502,192" fill="none" stroke="var(--teal)" stroke-width="2.2" stroke-linecap="round" marker-end="url(#arrow-teal)"/>`;
    }

    const labelOffsets = {
      "ARM": { H5: [-18, 22], H10: [0, -15], H20: [0, 23], H50: [0, -15], H100: [-24, 18] },
      "Full-Context": { H5: [0, -15], H10: [0, -15], H20: [24, -10], H50: [24, -10], H100: [26, 16] },
      "In-Context": { H5: [0, -15], H10: [26, 4], H20: [26, 5], H50: [-24, 16], H100: [-24, 16] }
    };

    let linesSvg = "";
    let markersSvg = "";
    let labelsSvg = "";
    seriesSpec.forEach(s => {
      if (!teaserVisible[s.key]) return;
      const pts = D.contextCompetition.cumulative[s.key];
      const d = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(pt.total).toFixed(1)},${yOf(pt.acc).toFixed(1)}`).join(" ");
      linesSvg += `<path pathLength="100" class="line-draw" style="--d:${s.delay}ms" d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.key === "ARM" ? 3.5 : 2.6}" stroke-linejoin="round" stroke-linecap="round"/>`;

      pts.forEach((pt, pi) => {
        const cx = xOf(pt.total), cy = yOf(pt.acc);
        const [dx, dy] = labelOffsets[s.key][pt.h] || [0, -15];
        const ptDelay = s.delay + 180 + pi * 95;
        labelsSvg += `<text class="label-fade chart-val" style="--d:${ptDelay + 90}ms" x="${(cx + dx).toFixed(1)}" y="${(cy + dy).toFixed(1)}" text-anchor="middle" fill="${s.color}" font-size="12.5" font-weight="800" font-family="var(--mono)">${pt.h}</text>`;

        const dataAttr = `data-tip="<strong>${s.label} · ${pt.h}</strong><br>Accuracy: <b>${pt.acc.toFixed(1)}%</b><br>Total Tokens: ${fmtNum(pt.total)}<br>Reasoner: ${fmtNum(pt.reasoner)}"`;
        if (s.marker === "triangle") {
          markersSvg += `<polygon class="tip-target dot-pop" style="--d:${ptDelay}ms" points="${cx},${cy - 7.5} ${cx - 7},${cy + 5.5} ${cx + 7},${cy + 5.5}" fill="${s.color}" stroke="var(--panel)" stroke-width="2" ${dataAttr}/>`;
        } else if (s.marker === "square") {
          markersSvg += `<rect class="tip-target dot-pop" style="--d:${ptDelay}ms" x="${cx - 5.5}" y="${cy - 5.5}" width="11" height="11" rx="2" fill="${s.color}" stroke="var(--panel)" stroke-width="2" ${dataAttr}/>`;
        } else {
          markersSvg += `<circle class="tip-target dot-pop" style="--d:${ptDelay}ms" cx="${cx}" cy="${cy}" r="6" fill="${s.color}" stroke="var(--panel)" stroke-width="2" ${dataAttr}/>`;
        }
      });
    });

    svg += linesSvg + markersSvg + labelsSvg + `</svg>`;

    const glassRed = teaserVisible["Full-Context"]
      ? `<div class="glass-callout red" style="right:2.5%; top:3.5%; --d:520ms">Long-Context Degradation<span>Full-Context drops 79.7% → 48.2%</span></div>`
      : "";
    const glassTeal = teaserVisible["In-Context"]
      ? `<div class="glass-callout teal" style="left:11%; top:56%; --d:600ms">Reasoning–Memory Context Competition<span>In-Context drops 79.2% → 37.8%</span></div>`
      : "";

    host.innerHTML = svg + glassRed + glassTeal;
    bindTips(host);
    animateStage(host, forceReplay);
  }

  document.querySelectorAll("#teaser-legend .legend-chip").forEach(btn => {
    btn.addEventListener("click", () => {
      const k = btn.dataset.series;
      if (teaserVisible[k] && Object.values(teaserVisible).filter(Boolean).length === 1) return;
      teaserVisible[k] = !teaserVisible[k];
      btn.classList.toggle("active", teaserVisible[k]);
      renderTeaserChart(true);
    });
  });

  // =========================================================================
  // 2. TABLE 1: RELATED WORK MATRIX (With Row Stagger Animation)
  // =========================================================================
  function renderComparisonTable(filter) {
    const tbody = document.getElementById("comparison-tbody");
    if (!tbody) return;
    const rows = D.comparisonMatrix.filter(r => filter === "all" ? true : (filter === "Decoupled" ? r.decoupling : !r.decoupling));
    const icon = v => v ? `<span class="check-yes" aria-label="Yes">✓</span>` : `<span class="check-no" aria-label="No">✕</span>`;
    tbody.innerHTML = rows.map((r, i) => `
      <tr class="row-anim ${r.isOurs ? "row-ours" : ""}" style="--rd:${i * 28}ms">
        <th scope="row">${r.system}</th>
        <td><span class="badge-cat ${r.isOurs ? "ours" : ""}">${r.isOurs ? "Decoupled · Ours" : r.category}</span></td>
        <td class="center">${icon(r.decoupling)}</td>
        <td class="center">${icon(r.provenance)}</td>
        <td class="center">${icon(r.freshness)}</td>
        <td class="center">${icon(r.trainingFree)}</td>
      </tr>
    `).join("");
  }

  document.querySelectorAll("#matrix-filter .pill").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#matrix-filter .pill").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      renderComparisonTable(btn.dataset.filter);
    });
  });

  // =========================================================================
  // 3. RQ1: LOCOMO MAIN RESULTS (Smooth Bar Growth + Table Stagger)
  // =========================================================================
  let rq1Backbone = "Qwen3.5-Plus";
  let rq1Metric = "f1";

  function renderRQ1(forceReplay) {
    const group = D.locomo.backbones[rq1Backbone];
    const pills = document.getElementById("rq1-pills");
    const host = document.getElementById("rq1-chart");
    const tbody = document.getElementById("rq1-tbody");
    const tblLabel = document.getElementById("rq1-table-label");
    if (!group || !host || !tbody) return;

    tblLabel.textContent = group.label;
    if (pills) {
      pills.innerHTML = group.highlights
        .map((h, i) => `<span class="hpill ${i === 0 ? "blue" : (i === 1 ? "green" : "amber")}">${ic(h.icon)} ${h.label}</span>`)
        .join("");
      hydrateIcons();
    }

    const timeBtn = document.querySelector('#rq1-metric [data-metric="time"]');
    const hasTime = group.methods.some(m => m.time != null);
    if (timeBtn) {
      timeBtn.disabled = !hasTime;
      timeBtn.style.opacity = hasTime ? "1" : "0.4";
      if (!hasTime && rq1Metric === "time") {
        rq1Metric = "f1";
        document.querySelectorAll("#rq1-metric .seg").forEach(b => b.classList.toggle("active", b.dataset.metric === "f1"));
        if (window.syncAllSlidingControls) window.syncAllSlidingControls();
      }
    }

    if (rq1Metric === "time") {
      const items = group.methods.filter(m => m.time != null);
      const W = 900, H = 280, m = { t: 18, r: 90, b: 24, l: 145 };
      const iw = W - m.l - m.r, ih = H - m.t - m.b;
      const maxT = Math.max(...items.map(d => d.time)) * 1.12;
      const rowH = ih / items.length;

      let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="LoCoMo memory construction time per turn.">`;
      items.forEach((d, idx) => {
        const y = m.t + idx * rowH + 6, bh = Math.min(28, rowH - 12), bw = (d.time / maxT) * iw;
        const fill = d.isOurs ? cvar("--green") : cvar("--line-2");
        const delay = idx * 45;
        svg += `<text x="${m.l - 14}" y="${y + bh / 2 + 5}" text-anchor="end" fill="${d.isOurs ? "var(--green)" : "var(--ink)"}" font-size="14" font-weight="${d.isOurs ? 750 : 550}">${d.name}</text>`;
        svg += `<rect class="tip-target bar-grow-x" style="--d:${delay}ms" x="${m.l}" y="${y}" width="${bw.toFixed(1)}" height="${bh}" rx="7" fill="${fill}" data-tip="<strong>${d.name}</strong><br>${d.time.toFixed(2)} s/Turn"/>`;
        svg += `<text class="label-fade chart-val" style="--d:${delay + 200}ms" x="${m.l + bw + 10}" y="${y + bh / 2 + 5}" fill="${d.isOurs ? "var(--green)" : "var(--ink-2)"}" font-size="13.5" font-family="var(--mono)" font-weight="${d.isOurs ? 750 : 550}">${d.time.toFixed(2)} s</text>`;
      });
      svg += `</svg>`;
      host.innerHTML = svg;
    } else {
      const cats = D.locomo.categories, methods = group.methods;
      const W = 920, H = 336, m = { t: 32, r: 22, b: 64, l: 50 };
      const iw = W - m.l - m.r, ih = H - m.t - m.b;
      const maxV = 70, yOf = v => m.t + ((maxV - v) / maxV) * ih;
      const groupW = iw / cats.length, barPad = 24, barW = (groupW - barPad * 2) / methods.length;
      const paletteBars = ["#a3aebc", "#90a1b5", "#e07b42", "#b3a5cc", "#84b5cc", "#6496cc", "#318e7e", cvar("--blue")];

      let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="LoCoMo ${rq1Metric.toUpperCase()} across 4 categories.">`;
      [0, 15, 30, 45, 60].forEach(yv => {
        const y = yOf(yv);
        svg += `<line x1="${m.l}" y1="${y}" x2="${W - m.r}" y2="${y}" stroke="var(--line)" stroke-dasharray="4 5"/>`;
        svg += `<text x="${m.l - 10}" y="${y + 4}" text-anchor="end" fill="var(--ink-3)" font-size="12.5" font-family="var(--mono)">${yv}</text>`;
      });

      let valLabels = "";
      cats.forEach((cat, ci) => {
        const gx = m.l + ci * groupW;
        svg += `<text x="${gx + groupW / 2}" y="${H - m.b + 24}" text-anchor="middle" fill="var(--ink)" font-size="14" font-weight="700">${cat}</text>`;
        methods.forEach((meth, mi) => {
          const val = meth[rq1Metric][ci], x = gx + barPad + mi * barW, y = yOf(val);
          const fill = meth.isOurs ? cvar("--blue") : paletteBars[mi % paletteBars.length];
          const delay = ci * 75 + mi * 22;
          const tip = `<strong>${meth.name} · ${cat}</strong><br>F1: <b>${meth.f1[ci].toFixed(1)}</b> · B1: <b>${meth.b1[ci].toFixed(1)}</b><br>Tokens: ${meth.tokens.map(t => t == null ? "—" : t).join("/")}`;
          svg += `<rect class="tip-target bar-grow-y" style="--d:${delay}ms" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(8, barW - 3).toFixed(1)}" height="${(yOf(0) - y).toFixed(1)}" rx="4" fill="${fill}" opacity="${meth.isOurs ? 1 : 0.8}" data-tip="${tip}"/>`;
          if (meth.isOurs) {
            valLabels += `<text class="label-fade chart-val" style="--d:${delay + 240}ms" x="${(x + (barW - 3) / 2).toFixed(1)}" y="${Math.max(m.t - 6, y - 8).toFixed(1)}" text-anchor="middle" fill="var(--blue)" font-size="12.5" font-family="var(--mono)" font-weight="800">${val.toFixed(1)}</text>`;
          }
        });
      });
      svg += valLabels;

      let legX = m.l;
      methods.forEach((meth, mi) => {
        const fill = meth.isOurs ? cvar("--blue") : paletteBars[mi % paletteBars.length];
        svg += `<rect x="${legX}" y="${H - 20}" width="10" height="10" rx="2.5" fill="${fill}"/>`;
        svg += `<text x="${legX + 14}" y="${H - 11}" fill="${meth.isOurs ? "var(--blue)" : "var(--ink-2)"}" font-size="12" font-family="var(--mono)" font-weight="${meth.isOurs ? 800 : 500}">${meth.name}</text>`;
        legX += meth.name.length * 7.3 + 27;
      });
      svg += `</svg>`;
      host.innerHTML = svg;
    }
    bindTips(host);
    animateStage(host, forceReplay);

    const methods = group.methods;
    const ranks = [0, 1, 2, 3].map(ci => {
      const f1s = [...new Set(methods.map(m => m.f1[ci]))].sort((a, b) => b - a);
      const b1s = [...new Set(methods.map(m => m.b1[ci]))].sort((a, b) => b - a);
      return { f1: [f1s[0], f1s[1]], b1: [b1s[0], b1s[1]] };
    });
    const times = methods.map(m => m.time).filter(t => t != null).sort((a, b) => a - b);
    const fmtScore = (val, pair) => val === pair[0] ? `<strong>${val.toFixed(1)}</strong>` : (val === pair[1] ? `<u>${val.toFixed(1)}</u>` : val.toFixed(1));

    tbody.innerHTML = methods.map((m, idx) => `
      <tr class="row-anim ${m.isOurs ? "row-ours" : ""}" style="--rd:${idx * 24}ms">
        <th scope="row">${m.name}</th>
        ${[0, 1, 2, 3].map(ci => `<td class="num">${fmtScore(m.f1[ci], ranks[ci].f1)} / ${fmtScore(m.b1[ci], ranks[ci].b1)}</td>`).join("")}
        <td class="num">${m.tokens.map(t => t == null ? "—" : t).join(" / ")}</td>
        <td class="num">${m.time == null ? "—" : (m.time === times[0] ? `<strong>${m.time.toFixed(2)}</strong>` : (m.time === times[1] ? `<u>${m.time.toFixed(2)}</u>` : m.time.toFixed(2)))}</td>
      </tr>
    `).join("");
  }

  document.querySelectorAll("#rq1-backbone .seg").forEach(btn => {
    btn.addEventListener("click", () => {
      rq1Backbone = btn.dataset.backbone;
      document.querySelectorAll("#rq1-backbone .seg").forEach(b => b.classList.toggle("active", b === btn));
      renderRQ1(true);
    });
  });
  document.querySelectorAll("#rq1-metric .seg").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      rq1Metric = btn.dataset.metric;
      document.querySelectorAll("#rq1-metric .seg").forEach(b => b.classList.toggle("active", b === btn));
      renderRQ1(true);
    });
  });

  // =========================================================================
  // 4. RQ5: ONLINE STREAMING
  // =========================================================================
  let rq5View = "accuracy";

  function renderRQ5(forceReplay) {
    const host = document.getElementById("rq5-chart");
    const tbody = document.getElementById("rq5-tbody");
    if (!host || !tbody) return;
    const items = D.streaming;

    if (rq5View === "accuracy") {
      const cats = [
        { k: "single", label: "Single-hop" },
        { k: "multi", label: "Multi-hop" },
        { k: "temp", label: "Temporal" },
        { k: "open", label: "Open-domain" }
      ];
      const W = 920, H = 322, m = { t: 32, r: 22, b: 62, l: 54 };
      const iw = W - m.l - m.r, ih = H - m.t - m.b;
      const yOf = v => m.t + ((105 - v) / 105) * ih;
      const groupW = iw / cats.length, barPad = 24, barW = (groupW - barPad * 2) / items.length;
      const colors = ["#a3aebc", "#e07b42", "#84b5cc", "#6496cc", "#318e7e", cvar("--amber"), cvar("--blue")];

      let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="AgentMemoryBench online streaming accuracy.">`;
      [0, 25, 50, 75, 100].forEach(yv => {
        const y = yOf(yv);
        svg += `<line x1="${m.l}" y1="${y}" x2="${W - m.r}" y2="${y}" stroke="var(--line)" stroke-dasharray="4 5"/>`;
        svg += `<text x="${m.l - 10}" y="${y + 4}" text-anchor="end" fill="var(--ink-3)" font-size="12.5" font-family="var(--mono)">${yv}%</text>`;
      });

      let valLabels = "";
      cats.forEach((cat, ci) => {
        const gx = m.l + ci * groupW;
        svg += `<text x="${gx + groupW / 2}" y="${H - m.b + 23}" text-anchor="middle" fill="var(--ink)" font-size="14" font-weight="700">${cat.label}</text>`;
        items.forEach((it, mi) => {
          const val = it[cat.k], x = gx + barPad + mi * barW, y = yOf(val);
          const delay = ci * 75 + mi * 22;
          svg += `<rect class="tip-target bar-grow-y" style="--d:${delay}ms" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(8, barW - 3).toFixed(1)}" height="${(yOf(0) - y).toFixed(1)}" rx="4" fill="${colors[mi]}" opacity="${it.isOurs ? 1 : 0.82}" data-tip="<strong>${it.name} · ${cat.label}</strong><br>Acc: <b>${val.toFixed(1)}%</b> · Total: ${fmtNum(it.total)} s"/>`;
          if (it.isOurs) {
            valLabels += `<text class="label-fade chart-val" style="--d:${delay + 230}ms" x="${(x + (barW - 3) / 2).toFixed(1)}" y="${Math.max(m.t - 6, y - 8).toFixed(1)}" text-anchor="middle" fill="var(--blue)" font-size="12.5" font-family="var(--mono)" font-weight="800">${val.toFixed(1)}</text>`;
          }
        });
      });
      svg += valLabels;

      let legX = m.l;
      items.forEach((it, mi) => {
        svg += `<rect x="${legX}" y="${H - 20}" width="10" height="10" rx="2.5" fill="${colors[mi]}"/>`;
        svg += `<text x="${legX + 14}" y="${H - 11}" fill="${it.isOurs ? "var(--blue)" : "var(--ink-2)"}" font-size="12" font-family="var(--mono)" font-weight="${it.isOurs ? 800 : 500}">${it.name}</text>`;
        legX += it.name.length * 7.4 + 32;
      });
      svg += `</svg>`;
      host.innerHTML = svg;
    } else {
      const W = 920, H = 290, m = { t: 18, r: 170, b: 22, l: 135 };
      const iw = W - m.l - m.r, ih = H - m.t - m.b, maxS = 43000, rowH = ih / items.length;
      let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Online streaming total execution time.">`;
      items.forEach((it, idx) => {
        const y = m.t + idx * rowH + 5, bh = Math.min(27, rowH - 10), tw = (it.total / maxS) * iw;
        const fill = it.isOurs ? cvar("--green") : (it.isSync ? cvar("--amber") : cvar("--line-2"));
        const delay = idx * 45;
        svg += `<text x="${m.l - 14}" y="${y + bh / 2 + 5}" text-anchor="end" fill="${it.isOurs ? "var(--green)" : "var(--ink)"}" font-size="14" font-weight="${it.isOurs ? 750 : 550}">${it.name}</text>`;
        svg += `<rect class="tip-target bar-grow-x" style="--d:${delay}ms" x="${m.l}" y="${y}" width="${tw.toFixed(1)}" height="${bh}" rx="7" fill="${fill}" data-tip="<strong>${it.name}</strong><br>Total: <b>${fmtNum(it.total)} s</b> · Late: ${it.late} s/QA"/>`;
        svg += `<text class="label-fade chart-val" style="--d:${delay + 210}ms" x="${m.l + tw + 10}" y="${y + bh / 2 + 5}" fill="${it.isOurs ? "var(--green)" : "var(--ink-2)"}" font-size="13" font-family="var(--mono)" font-weight="${it.isOurs ? 800 : 550}">${fmtNum(it.total)} s${it.isOurs ? " (−49.1% vs. Sync)" : ""}</text>`;
      });
      svg += `</svg>`;
      host.innerHTML = svg;
    }
    bindTips(host);
    animateStage(host, forceReplay);

    tbody.innerHTML = items.map((it, idx) => `
      <tr class="row-anim ${it.isOurs ? "row-ours" : ""}" style="--rd:${idx * 24}ms">
        <th scope="row">${it.name}</th>
        <td class="num">${it.single.toFixed(1)}</td>
        <td class="num">${it.multi.toFixed(1)}</td>
        <td class="num">${it.temp.toFixed(1)}</td>
        <td class="num">${it.open.toFixed(1)}</td>
        <td class="num">${it.late.toFixed(1)}</td>
        <td class="num">${it.mem == null ? "—" : fmtNum(it.mem)}</td>
        <td class="num">${fmtNum(it.total)}</td>
      </tr>
    `).join("");
  }

  document.querySelectorAll("#rq5-view .seg").forEach(btn => {
    btn.addEventListener("click", () => {
      rq5View = btn.dataset.view;
      document.querySelectorAll("#rq5-view .seg").forEach(b => b.classList.toggle("active", b === btn));
      renderRQ5(true);
    });
  });

  // =========================================================================
  // 5. RQ4 CONTEXT COMPETITION (Animate on Init/Mode Switch; Instant on Slider Scrub)
  // =========================================================================
  let rq4Idx = 4;
  let rq4Mode = "cumulative";

  function renderRQ4(animateMode) {
    const label = document.getElementById("horizon-label");
    const readout = document.getElementById("horizon-readout");
    const host = document.getElementById("rq4-chart");
    if (!host || !readout) return;

    const HName = D.contextCompetition.horizons[rq4Idx];
    const sess = D.contextCompetition.sessions[rq4Idx];
    label.textContent = `${HName} (${sess} sessions)`;

    const fc = D.contextCompetition.cumulative["Full-Context"][rq4Idx];
    const icPt = D.contextCompetition.cumulative["In-Context"][rq4Idx];
    const arm = D.contextCompetition.cumulative["ARM"][rq4Idx];

    if (rq4Mode === "cumulative") {
      readout.innerHTML = `
        <div class="h-card"><div class="h-name">Full-Context · ${HName}</div><div class="h-acc" style="color:var(--orange)">${fc.acc.toFixed(1)}%</div><div class="h-tok">${fmtNum(fc.total)} tokens</div></div>
        <div class="h-card"><div class="h-name">In-Context · ${HName}</div><div class="h-acc" style="color:var(--teal)">${icPt.acc.toFixed(1)}%</div><div class="h-tok">${fmtNum(icPt.total)} tokens</div></div>
        <div class="h-card ours"><div class="h-name">ARM (Ours) · ${HName}</div><div class="h-acc" style="color:var(--green)">${arm.acc.toFixed(1)}%</div><div class="h-tok">Reasoner ${fmtNum(arm.reasoner)} / Total ${fmtNum(arm.total)}</div></div>
      `;
    } else {
      const ffc = D.contextCompetition.fixedControl["Full-Context"][rq4Idx];
      const fic = D.contextCompetition.fixedControl["In-Context"][rq4Idx];
      const farm = D.contextCompetition.fixedControl["ARM"][rq4Idx];
      readout.innerHTML = `
        <div class="h-card"><div class="h-name">Full-Context · Fixed-Question Control · ${HName}</div><div class="h-acc" style="color:var(--orange)">${ffc.toFixed(1)}%</div><div class="h-tok">−49.9% decline (H5 → H100)</div></div>
        <div class="h-card"><div class="h-name">In-Context · Fixed-Question Control · ${HName}</div><div class="h-acc" style="color:var(--teal)">${fic.toFixed(1)}%</div><div class="h-tok">−40.0% decline (H5 → H100)</div></div>
        <div class="h-card ours"><div class="h-name">ARM (Ours) · Fixed-Question Control · ${HName}</div><div class="h-acc" style="color:var(--green)">${farm.toFixed(1)}%</div><div class="h-tok">Only −19.3% decline (H5 → H100)</div></div>
      `;
    }

    const useAnim = animateMode !== "scrub";
    const barCls = useAnim ? "bar-grow-y" : "";
    const lineCls = useAnim ? "line-draw" : "";
    const dotCls = useAnim ? "dot-pop" : "";

    const W = 900, H = 325, m = { t: 28, r: rq4Mode === "cumulative" ? 72 : 36, b: 44, l: 58 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const xOf = idx => m.l + (idx + 0.5) * (iw / 5);
    const yAcc = v => m.t + ((100 - v) / 70) * ih;
    const yTok = t => m.t + ((540000 - t) / 540000) * ih;

    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="RQ4 Context competition chart.">
      <defs><pattern id="arm-hatch" width="6" height="6" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="var(--blue-soft)"/><line x1="0" y1="0" x2="0" y2="6" stroke="var(--blue)" stroke-width="2.2" opacity="0.65"/></pattern></defs>`;

    const colW = iw / 5;
    svg += `<rect x="${(m.l + rq4Idx * colW + 4).toFixed(1)}" y="${m.t}" width="${(colW - 8).toFixed(1)}" height="${ih}" rx="12" fill="var(--blue-soft)" opacity="0.5"/>`;

    [40, 55, 70, 85, 100].forEach(yv => {
      const y = yAcc(yv);
      svg += `<line x1="${m.l}" y1="${y}" x2="${W - m.r}" y2="${y}" stroke="var(--line)" stroke-dasharray="4 5"/>`;
      svg += `<text x="${m.l - 10}" y="${y + 4}" text-anchor="end" fill="var(--ink-3)" font-size="12.5" font-family="var(--mono)">${yv}%</text>`;
    });

    if (rq4Mode === "cumulative") {
      [0, 150000, 300000, 450000].forEach(tv => {
        svg += `<text x="${W - m.r + 10}" y="${yTok(tv) + 4}" fill="var(--ink-3)" font-size="12" font-family="var(--mono)">${tv === 0 ? "0" : tv / 1000 + "k"}</text>`;
      });
      D.contextCompetition.horizons.forEach((h, i) => {
        const cx = xOf(i), bw = 22, base = yTok(0), dly = i * 65;
        const fPt = D.contextCompetition.cumulative["Full-Context"][i];
        const iPt = D.contextCompetition.cumulative["In-Context"][i];
        const aPt = D.contextCompetition.cumulative["ARM"][i];
        svg += `<rect class="tip-target ${barCls}" style="--d:${dly}ms" x="${cx - bw * 1.6}" y="${yTok(fPt.total)}" width="${bw}" height="${base - yTok(fPt.total)}" rx="4" fill="var(--orange)" opacity="0.34" data-tip="<strong>Full-Context · ${h}</strong><br>${fmtNum(fPt.total)} tokens"/>`;
        svg += `<rect class="tip-target ${barCls}" style="--d:${dly + 35}ms" x="${cx - bw * 0.5}" y="${yTok(iPt.total)}" width="${bw}" height="${base - yTok(iPt.total)}" rx="4" fill="var(--teal)" opacity="0.36" data-tip="<strong>In-Context · ${h}</strong><br>${fmtNum(iPt.total)} tokens"/>`;
        const aTotalY = yTok(aPt.total), aReasY = yTok(aPt.reasoner);
        svg += `<rect class="tip-target ${barCls}" style="--d:${dly + 70}ms" x="${cx + bw * 0.6}" y="${aTotalY}" width="${bw}" height="${aReasY - aTotalY}" rx="4" fill="url(#arm-hatch)" stroke="var(--blue)" stroke-width="1" data-tip="<strong>ARM Memorizer · ${h}</strong><br>${fmtNum(aPt.total - aPt.reasoner)} tokens"/>`;
        svg += `<rect class="tip-target ${barCls}" style="--d:${dly + 70}ms" x="${cx + bw * 0.6}" y="${aReasY}" width="${bw}" height="${base - aReasY}" rx="4" fill="var(--blue)" opacity="0.82" data-tip="<strong>ARM Reasoner · ${h}</strong><br>${fmtNum(aPt.reasoner)} tokens"/>`;
      });
    }

    let rq4Lines = "";
    let rq4Dots = "";
    const activeNodes = [];
    [{ key: "Full-Context", color: cvar("--orange"), dly: 40 }, { key: "In-Context", color: cvar("--teal"), dly: 120 }, { key: "ARM", color: cvar("--blue"), dly: 200 }].forEach(ls => {
      const vals = rq4Mode === "cumulative" ? D.contextCompetition.cumulative[ls.key].map(p => p.acc) : D.contextCompetition.fixedControl[ls.key];
      const pathD = vals.map((v, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yAcc(v).toFixed(1)}`).join(" ");
      rq4Lines += `<path pathLength="100" class="${lineCls}" style="--d:${ls.dly}ms" d="${pathD}" fill="none" stroke="${ls.color}" stroke-width="${ls.key === "ARM" ? 3.5 : 2.5}" stroke-linecap="round" stroke-linejoin="round"/>`;
      vals.forEach((v, i) => {
        const cx = xOf(i), cy = yAcc(v), active = i === rq4Idx;
        rq4Dots += `<circle class="tip-target ${dotCls}" style="--d:${ls.dly + 160 + i * 70}ms" cx="${cx}" cy="${cy}" r="${active ? 7 : 5}" fill="${ls.color}" stroke="var(--panel)" stroke-width="2" data-tip="<strong>${ls.key} · ${D.contextCompetition.horizons[i]}</strong><br><b>${v.toFixed(1)}%</b>"/>`;
        if (active) activeNodes.push({ key: ls.key, color: ls.color, val: v, cx, cy, ly: cy });
      });
    });

    // Collision-free vertical pill solver: guaranteed non-overlapping & never occluded by lines or bars
    activeNodes.sort((a, b) => a.cy - b.cy);
    const minGap = 25;
    const minY = m.t + 12;
    const maxY = H - m.b - 13;
    for (let i = 1; i < activeNodes.length; i += 1) {
      if (activeNodes[i].ly < activeNodes[i - 1].ly + minGap) {
        activeNodes[i].ly = activeNodes[i - 1].ly + minGap;
      }
    }
    if (activeNodes.length && activeNodes[activeNodes.length - 1].ly > maxY) {
      activeNodes[activeNodes.length - 1].ly = maxY;
      for (let i = activeNodes.length - 2; i >= 0; i -= 1) {
        if (activeNodes[i].ly > activeNodes[i + 1].ly - minGap) {
          activeNodes[i].ly = activeNodes[i + 1].ly - minGap;
        }
      }
    }
    if (activeNodes.length && activeNodes[0].ly < minY) {
      activeNodes[0].ly = minY;
      for (let i = 1; i < activeNodes.length; i += 1) {
        if (activeNodes[i].ly < activeNodes[i - 1].ly + minGap) {
          activeNodes[i].ly = activeNodes[i - 1].ly + minGap;
        }
      }
    }

    const placeLeft = rq4Idx === 4;
    const pillW = 54, pillH = 21;
    let rq4Labels = "";
    activeNodes.forEach(n => {
      const px = placeLeft ? n.cx - 15 - pillW : n.cx + 15;
      const py = n.ly - pillH / 2;
      const edgeX = placeLeft ? px + pillW : px;
      const dotEdgeX = placeLeft ? n.cx - 8 : n.cx + 8;
      rq4Labels += `<line x1="${dotEdgeX.toFixed(1)}" y1="${n.cy.toFixed(1)}" x2="${edgeX.toFixed(1)}" y2="${n.ly.toFixed(1)}" stroke="${n.color}" stroke-width="1.4" stroke-opacity="0.65"/>`;
      rq4Labels += `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pillW}" height="${pillH}" rx="6.5" fill="var(--panel)" fill-opacity="0.95" stroke="${n.color}" stroke-width="1.35"/>`;
      rq4Labels += `<text class="chart-val" x="${(px + pillW / 2).toFixed(1)}" y="${(n.ly + 4.2).toFixed(1)}" text-anchor="middle" fill="${n.color}" font-size="12" font-family="var(--mono)" font-weight="800">${n.val.toFixed(1)}%</text>`;
    });

    svg += rq4Lines + rq4Dots + rq4Labels;

    D.contextCompetition.horizons.forEach((h, i) => {
      svg += `<text x="${xOf(i)}" y="${H - 12}" text-anchor="middle" fill="${i === rq4Idx ? "var(--blue)" : "var(--ink-2)"}" font-size="13.5" font-family="var(--mono)" font-weight="${i === rq4Idx ? 800 : 550}">${h}</text>`;
    });
    svg += `</svg>`;
    host.innerHTML = svg;
    bindTips(host);
    if (animateMode === "replay") animateStage(host, true);
    else if (animateMode === "init") animateStage(host, false);
    else host.classList.add("is-animated");
  }

  document.getElementById("horizon-slider")?.addEventListener("input", e => { rq4Idx = Number(e.target.value); renderRQ4("scrub"); });
  document.querySelectorAll("#rq4-mode .seg").forEach(btn => {
    btn.addEventListener("click", () => {
      rq4Mode = btn.dataset.rq4;
      document.querySelectorAll("#rq4-mode .seg").forEach(b => b.classList.toggle("active", b === btn));
      renderRQ4("replay");
    });
  });

  // =========================================================================
  // 6. RQ2 ABLATION STUDY
  // =========================================================================
  let rq2Metric = "avg";
  function renderRQ2(forceReplay) {
    const host = document.getElementById("rq2-chart");
    const tbody = document.getElementById("rq2-tbody");
    if (!host || !tbody) return;

    const getVal = item => rq2Metric === "avg" ? item.f1.reduce((a, b) => a + b, 0) / 4 : (rq2Metric === "multi" ? item.f1[1] : (rq2Metric === "temp" ? item.f1[2] : item.tokens[0]));
    const fullVal = getVal(D.ablation[0]), maxV = rq2Metric === "tokens" ? 16000 : 62;
    const W = 900, H = 290, m = { t: 16, r: 145, b: 18, l: 235 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b, rowH = ih / D.ablation.length;

    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="RQ2 Ablation chart.">`;
    D.ablation.forEach((item, idx) => {
      const val = getVal(item), y = m.t + idx * rowH + 5, bh = Math.min(26, rowH - 10), bw = (val / maxV) * iw;
      const isBadToken = rq2Metric === "tokens" && val > fullVal * 1.5;
      const fill = item.isOurs ? cvar("--blue") : (isBadToken ? cvar("--red") : cvar("--line-2"));
      const diff = val - fullVal;
      const diffStr = item.isOurs ? "Full" : (rq2Metric === "tokens" ? `${diff >= 0 ? "+" : ""}${fmtNum(Math.round(diff))}` : `${diff.toFixed(1)} pp`);
      const dly = idx * 45;
      svg += `<text x="${m.l - 14}" y="${y + bh / 2 + 5}" text-anchor="end" fill="${item.isOurs ? "var(--blue)" : "var(--ink)"}" font-size="14" font-weight="${item.isOurs ? 750 : 550}">${item.name}</text>`;
      svg += `<rect class="tip-target bar-grow-x" style="--d:${dly}ms" x="${m.l}" y="${y}" width="${bw.toFixed(1)}" height="${bh}" rx="7" fill="${fill}" data-tip="<strong>${item.name}</strong><br>${item.note}"/>`;
      svg += `<text class="label-fade chart-val" style="--d:${dly + 210}ms" x="${m.l + bw + 10}" y="${y + bh / 2 + 5}" fill="${item.isOurs ? "var(--blue)" : (isBadToken ? "var(--red)" : "var(--ink-2)")}" font-size="13" font-family="var(--mono)" font-weight="${item.isOurs || isBadToken ? 750 : 550}">${rq2Metric === "tokens" ? fmtNum(val) : val.toFixed(1)} (${diffStr})</text>`;
    });
    svg += `</svg>`;
    host.innerHTML = svg;
    bindTips(host);
    animateStage(host, forceReplay);

    tbody.innerHTML = D.ablation.map((item, idx) => `
      <tr class="row-anim ${item.isOurs ? "row-ours" : ""}" style="--rd:${idx * 24}ms">
        <th scope="row">${item.name}</th>
        ${[0, 1, 2, 3].map(i => `<td class="num">${item.f1[i].toFixed(1)} / ${item.b1[i].toFixed(1)}</td>`).join("")}
        <td class="num">${item.tokens.join(" / ")}</td>
      </tr>
    `).join("");
  }

  document.querySelectorAll("#rq2-metric .seg").forEach(btn => {
    btn.addEventListener("click", () => {
      rq2Metric = btn.dataset.ab;
      document.querySelectorAll("#rq2-metric .seg").forEach(b => b.classList.toggle("active", b === btn));
      renderRQ2(true);
    });
  });

  // =========================================================================
  // 7. RQ3 REASONER SCALING
  // =========================================================================
  let rq3Metric = "f1";
  function renderRQ3(forceReplay) {
    const host = document.getElementById("rq3-chart");
    const tbody = document.getElementById("rq3-tbody");
    if (!host || !tbody) return;
    const pick = (row, side) => rq3Metric === "f1" ? row[side].overall[0] : (rq3Metric === "b1" ? row[side].overall[1] : row[side].multi[0]);

    const W = 900, H = 298, m = { t: 34, r: 22, b: 44, l: 50 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b, yOf = v => m.t + ((64 - v) / 64) * ih, groupW = iw / D.scaling.length;

    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="RQ3 Reasoner scaling chart.">`;
    [0, 15, 30, 45, 60].forEach(yv => {
      const y = yOf(yv);
      svg += `<line x1="${m.l}" y1="${y}" x2="${W - m.r}" y2="${y}" stroke="var(--line)" stroke-dasharray="4 5"/>`;
      svg += `<text x="${m.l - 10}" y="${y + 4}" text-anchor="end" fill="var(--ink-3)" font-size="12.5" font-family="var(--mono)">${yv}</text>`;
    });

    let rq3Labels = "";
    D.scaling.forEach((row, i) => {
      const cx = m.l + (i + 0.5) * groupW, vFull = pick(row, "full"), vArm = pick(row, "arm"), bw = 46, dly = i * 80;
      svg += `<rect class="tip-target bar-grow-y" style="--d:${dly}ms" x="${cx - bw - 5}" y="${yOf(vFull)}" width="${bw}" height="${yOf(0) - yOf(vFull)}" rx="6" fill="var(--orange)" opacity="0.82" data-tip="<strong>Full-Context · ${row.label}</strong><br>${vFull.toFixed(1)}"/>`;
      rq3Labels += `<text class="label-fade chart-val" style="--d:${dly + 220}ms" x="${cx - bw / 2 - 5}" y="${yOf(vFull) - 8}" text-anchor="middle" fill="var(--orange)" font-size="12.5" font-family="var(--mono)" font-weight="750">${vFull.toFixed(1)}</text>`;
      svg += `<rect class="tip-target bar-grow-y" style="--d:${dly + 55}ms" x="${cx + 5}" y="${yOf(vArm)}" width="${bw}" height="${yOf(0) - yOf(vArm)}" rx="6" fill="var(--blue)" data-tip="<strong>ARM · ${row.label}</strong><br>${vArm.toFixed(1)} (${(vArm / vFull).toFixed(2)}×)"/>`;
      rq3Labels += `<text class="label-fade chart-val" style="--d:${dly + 275}ms" x="${cx + bw / 2 + 5}" y="${yOf(vArm) - 8}" text-anchor="middle" fill="var(--blue)" font-size="13" font-family="var(--mono)" font-weight="800">${vArm.toFixed(1)}</text>`;
      svg += `<text x="${cx}" y="${H - 12}" text-anchor="middle" fill="var(--ink)" font-size="14" font-family="var(--mono)" font-weight="700">${row.label}</text>`;
    });
    svg += rq3Labels;
    svg += `<rect x="${m.l}" y="6" width="11" height="11" rx="3" fill="var(--orange)" opacity="0.85"/><text x="${m.l + 16}" y="16" fill="var(--ink-2)" font-size="12.5" font-family="var(--mono)">Full-Context</text>`;
    svg += `<rect x="${m.l + 130}" y="6" width="11" height="11" rx="3" fill="var(--blue)"/><text x="${m.l + 146}" y="16" fill="var(--blue)" font-size="12.5" font-family="var(--mono)" font-weight="750">ARM (Memorizer = Qwen3.5-Plus)</text>`;
    svg += `</svg>`;
    host.innerHTML = svg;
    bindTips(host);
    animateStage(host, forceReplay);

    const fmtPair = p => `${p[0].toFixed(1)} / ${p[1].toFixed(1)}`;
    tbody.innerHTML = D.scaling.map((row, idx) => `
      <tr class="row-anim" style="--rd:${idx * 36}ms"><th scope="row" rowspan="2">${row.label}</th><td>Full-Context</td><td class="num">${fmtPair(row.full.single)}</td><td class="num">${fmtPair(row.full.multi)}</td><td class="num">${fmtPair(row.full.temp)}</td><td class="num">${fmtPair(row.full.open)}</td><td class="num">${fmtPair(row.full.overall)}</td></tr>
      <tr class="row-anim row-ours" style="--rd:${idx * 36 + 18}ms"><td>ARM</td><td class="num">${fmtPair(row.arm.single)}</td><td class="num">${fmtPair(row.arm.multi)}</td><td class="num">${fmtPair(row.arm.temp)}</td><td class="num">${fmtPair(row.arm.open)}</td><td class="num">${fmtPair(row.arm.overall)}</td></tr>
    `).join("");
  }

  document.querySelectorAll("#rq3-metric .seg").forEach(btn => {
    btn.addEventListener("click", () => {
      rq3Metric = btn.dataset.sc;
      document.querySelectorAll("#rq3-metric .seg").forEach(b => b.classList.toggle("active", b === btn));
      renderRQ3(true);
    });
  });

  // =========================================================================
  // 8. APPENDIX: LONGMEMEVAL-M (~1.5M TOKENS) & GPT-6 MEMORY QUALITY AUDIT
  // =========================================================================
  function renderLongMem(forceReplay) {
    const lmHost = document.getElementById("longmem-chart");
    const lmTbody = document.getElementById("longmem-tbody");
    if (!lmHost) return;

    const metrics = D.longMemEvalM.metrics, methods = D.longMemEvalM.methods;
    const W = 900, H = 315, m = { t: 30, r: 22, b: 64, l: 50 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b, yOf = v => m.t + ((96 - v) / 96) * ih;
    const groupW = iw / metrics.length, colors = ["#e05a1b", "#7f94b0", "#0b8f84", cvar("--blue")];

    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="LongMemEval-M accuracy chart.">`;
    [0, 25, 50, 75].forEach(yv => {
      const y = yOf(yv);
      svg += `<line x1="${m.l}" y1="${y}" x2="${W - m.r}" y2="${y}" stroke="var(--line)" stroke-dasharray="4 5"/>`;
      svg += `<text x="${m.l - 10}" y="${y + 4}" text-anchor="end" fill="var(--ink-3)" font-size="12.5" font-family="var(--mono)">${yv}%</text>`;
    });

    let lmLabels = "";
    metrics.forEach((met, ci) => {
      const gx = m.l + ci * groupW, pad = 16, bw = (groupW - pad * 2) / methods.length;
      svg += `<text x="${gx + groupW / 2}" y="${H - 36}" text-anchor="middle" fill="${ci === 6 ? "var(--blue)" : "var(--ink)"}" font-size="13" font-family="var(--mono)" font-weight="${ci === 6 ? 800 : 650}">${met}</text>`;
      methods.forEach((meth, mi) => {
        const val = meth.values[ci], x = gx + pad + mi * bw, y = yOf(val);
        const dly = ci * 55 + mi * 20;
        svg += `<rect class="tip-target bar-grow-y" style="--d:${dly}ms" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(10, bw - 3).toFixed(1)}" height="${(yOf(0) - y).toFixed(1)}" rx="4" fill="${colors[mi]}" opacity="${meth.isOurs ? 1 : 0.82}" data-tip="<strong>${meth.name} · ${met}</strong><br><b>${val.toFixed(1)}%</b>"/>`;
        if (meth.isOurs) {
          lmLabels += `<text class="label-fade chart-val" style="--d:${dly + 220}ms" x="${(x + (bw - 3) / 2).toFixed(1)}" y="${Math.max(m.t - 6, y - 8).toFixed(1)}" text-anchor="middle" fill="var(--blue)" font-size="12.5" font-family="var(--mono)" font-weight="800">${val.toFixed(1)}</text>`;
        }
      });
    });
    svg += lmLabels;

    let lx = m.l;
    methods.forEach((meth, mi) => {
      svg += `<rect x="${lx}" y="${H - 18}" width="10" height="10" rx="2.5" fill="${colors[mi]}"/>`;
      svg += `<text x="${lx + 14}" y="${H - 9}" fill="${meth.isOurs ? "var(--blue)" : "var(--ink-2)"}" font-size="12" font-family="var(--mono)" font-weight="${meth.isOurs ? 800 : 550}">${meth.name}</text>`;
      lx += meth.name.length * 7.4 + 34;
    });
    svg += `</svg>`;
    lmHost.innerHTML = svg;
    bindTips(lmHost);
    animateStage(lmHost, forceReplay);

    if (lmTbody) {
      const bestByCol = metrics.map((_, ci) => Math.max(...methods.map(mt => mt.values[ci])));
      lmTbody.innerHTML = methods.map((mt, idx) => `
        <tr class="row-anim ${mt.isOurs ? "row-ours" : ""}" style="--rd:${idx * 26}ms">
          <th scope="row">${mt.name}</th>
          ${mt.values.map((v, ci) => `<td class="num">${v === bestByCol[ci] ? `<strong>${v.toFixed(1)}</strong>` : v.toFixed(1)}</td>`).join("")}
        </tr>
      `).join("");
    }
  }

  function renderAudit() {
    const auHost = document.getElementById("audit-chart");
    if (!auHost) return;
    auHost.innerHTML = D.memoryAudit.map(a => `
      <div class="audit-item">
        <div class="audit-row-head">
          <strong>${ic(a.type.startsWith("E") ? "history" : "network")} ${a.type} (n = ${a.total})</strong>
          <span>${a.supportedPct.toFixed(1)}% Supported</span>
        </div>
        <div class="audit-bar"><div class="audit-seg-sup" style="width:${a.supportedPct}%"></div><div class="audit-seg-inc" style="width:${a.incompletePct}%"></div></div>
        <div class="audit-legend">
          <span><i class="swatch green"></i> Supported: <strong>${a.supported}</strong> (${a.supportedPct.toFixed(1)}%)</span>
          <span><i class="swatch orange"></i> Incomplete: <strong>${a.incomplete}</strong> (${a.incompletePct.toFixed(1)}%)</span>
          <span style="color:var(--green);font-weight:750;">Incorrect: 0 (0.0%)</span>
        </div>
      </div>
    `).join("");
    hydrateIcons();
  }

  // =========================================================================
  // 9. RQ6 CASE STUDY STEPPER (Smooth Panel Lift on Step Change)
  // =========================================================================
  let caseStep = 1;
  let caseTimer = null;

  function renderCaseStudy(animate) {
    const stepper = document.getElementById("case-stepper");
    const diagram = document.getElementById("case-diagram");
    const prog = document.getElementById("case-progress");
    if (!stepper || !diagram) return;

    prog.textContent = `Step ${caseStep} / 4`;
    stepper.innerHTML = D.caseSteps.map(s => `
      <li>
        <button type="button" class="case-step-btn ${s.id === caseStep ? "active" : ""}" data-cstep="${s.id}">
          <span class="cs-ic">${ic(s.icon)}</span>
          <div class="cs-body">
            <strong>${s.badge} · ${s.title}</strong>
            <span>${s.sub}</span>
          </div>
        </button>
      </li>
    `).join("");

    stepper.querySelectorAll(".case-step-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        stopCaseAuto();
        caseStep = Number(btn.dataset.cstep);
        renderCaseStudy(true);
      });
    });

    const isRevised = caseStep >= 3, showE21 = caseStep >= 2, showS8 = caseStep >= 3, showReasoner = caseStep >= 4;
    diagram.innerHTML = `
      <div class="case-zone ${caseStep <= 2 || showReasoner ? "lit" : ""} ${animate && caseStep === 1 ? "panel-anim" : ""}">
        <div class="cz-head"><span style="color:var(--blue);">${ic("scroll-text")} Level 1 · Trajectory</span><span>Raw Trajectory</span></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;font-size:14.5px;">
          <div style="padding:10px 12px;border-radius:10px;background:var(--bg1);border:1.5px solid ${caseStep === 1 ? "var(--blue)" : "var(--line)"};">
            <strong style="font-family:var(--mono);color:var(--blue)">τ13</strong> · "Schedule meetings at <u>9:00 AM</u>."
          </div>
          <div style="padding:10px 12px;border-radius:10px;background:${showE21 ? "var(--blue-soft)" : "var(--bg1)"};border:1.5px solid ${caseStep === 2 || showReasoner ? "var(--blue)" : "var(--line)"};opacity:${showE21 ? 1 : 0.35};">
            <strong style="font-family:var(--mono);color:var(--blue)">τ84</strong> · "Move meetings to <u>3:00 PM</u>."
          </div>
        </div>
      </div>

      <div class="case-zone ${showE21 ? "lit-green" : ""} ${animate && caseStep === 2 ? "panel-anim" : ""}" style="opacity:${showE21 ? 1 : 0.35};">
        <div class="cz-head"><span style="color:var(--green);">${ic("history")} Level 2 · Episodic Memory</span><span>Append-Only</span></div>
        <div style="font-size:14.5px;">
          <strong style="font-family:var(--mono);color:var(--green)">+ e21:</strong> User changed meeting time to 3:00 PM · <span style="font-family:var(--mono);color:var(--green);font-weight:700;">prov(τ84)</span>
        </div>
      </div>

      <div class="case-zone ${caseStep === 3 ? "lit-amber" : (isRevised ? "lit-green" : "")} ${animate && caseStep === 3 ? "panel-anim" : ""}" style="opacity:1;">
        <div class="cz-head"><span style="color:var(--amber);">${ic("network")} Level 3 · Semantic Memory</span><span>Provenance Verification</span></div>
        <div style="display:flex;flex-direction:column;gap:8px;font-size:14.5px;">
          <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 12px;border-radius:10px;background:var(--bg1);border:1px solid var(--line);">
            <span><strong style="font-family:var(--mono)">s3:</strong> Meeting time = 9:00 AM</span>
            <span class="status-pill ${isRevised ? "superseded" : "active"}">${isRevised ? "superseded" : "active"}</span>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 12px;border-radius:10px;background:${showS8 ? "var(--green-soft)" : "var(--bg1)"};border:1.5px solid ${showS8 ? "var(--green)" : "var(--line)"};opacity:${showS8 ? 1 : 0.3};">
            <span><strong style="font-family:var(--mono);color:var(--green)">+ s8:</strong> Meeting time = 3:00 PM · <code style="font-family:var(--mono);font-size:12.5px">prov(e21, τ84)</code></span>
            <span class="status-pill active">active</span>
          </div>
        </div>
      </div>

      <div class="case-zone ${showReasoner ? "lit" : ""} ${animate && caseStep === 4 ? "panel-anim" : ""}" style="opacity:${showReasoner ? 1 : 0.35};">
        <div class="cz-head"><span style="color:var(--blue);">${ic("bot")} Level 4 · Working Memory (Reasoner)</span><span>Query: Meeting time?</span></div>
        <div class="prov-chain">
          <span class="prov-node">s8 [active]</span>
          <span>→</span>
          <span class="prov-node">e21</span>
          <span>→</span>
          <span class="prov-node">τ84</span>
          <span>⇒</span>
          <span style="color:var(--blue);">Answer: 3:00 PM</span>
        </div>
      </div>
    `;
    hydrateIcons();
  }

  const casePlayBtn = document.getElementById("case-play-btn");
  function stopCaseAuto() {
    if (caseTimer) {
      clearInterval(caseTimer);
      caseTimer = null;
      if (casePlayBtn) {
        casePlayBtn.innerHTML = `${ic("play")} Auto-Play`;
        hydrateIcons();
      }
    }
  }
  casePlayBtn?.addEventListener("click", () => {
    if (caseTimer) stopCaseAuto();
    else {
      casePlayBtn.textContent = "❚❚ Pause";
      caseTimer = setInterval(() => { caseStep = (caseStep % 4) + 1; renderCaseStudy(true); }, 2500);
    }
  });

  // Deep-Dive Tabs with Smooth Cross-Fade Lift + Active Chart Growth Replay
  document.querySelectorAll("#deep-tabs .deep-tab").forEach(btn => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.panel;
      document.querySelectorAll("#deep-tabs .deep-tab").forEach(b => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll(".deep-panel").forEach(panel => {
        const show = panel.id === targetId;
        panel.hidden = !show;
        panel.classList.toggle("active", show);
        if (show) {
          panel.classList.remove("panel-anim");
          void panel.offsetWidth;
          panel.classList.add("panel-anim");
        }
      });
      // Replay the revealed panel's chart growth smoothly and align inner segmented pills
      if (targetId === "panel-rq4") renderRQ4("replay");
      else if (targetId === "panel-rq2") renderRQ2(true);
      else if (targetId === "panel-rq3") renderRQ3(true);
      else if (targetId === "panel-longmem") renderLongMem(true);
      else if (targetId === "panel-audit") renderAudit();
      requestAnimationFrame(() => {
        if (window.syncAllSlidingControls) window.syncAllSlidingControls();
      });
    });
  });

  function bindTips(container) {
    container.querySelectorAll(".tip-target").forEach(el => {
      el.style.cursor = "pointer";
      el.addEventListener("mousemove", e => showTip(e, el.dataset.tip));
      el.addEventListener("mouseenter", e => showTip(e, el.dataset.tip));
      el.addEventListener("mouseleave", hideTip);
    });
  }

  function renderAll() {
    renderTeaserChart(false);
    renderComparisonTable("all");
    renderRQ1(false);
    renderRQ5(false);
    renderRQ4("init");
    renderRQ2(false);
    renderRQ3(false);
    renderLongMem(false);
    renderAudit();
    renderCaseStudy(false);
  }

  renderAll();
  window.addEventListener("themechange", () => {
    renderTeaserChart(false);
    renderRQ1(false);
    renderRQ5(false);
    renderRQ4("scrub");
    renderRQ2(false);
    renderRQ3(false);
    renderLongMem(false);
  });
})();
