/**
 * formula-graph P1 模块化分析台、物理常数/SI量纲三维联动、白话口径速查与讲义/台账导出引擎
 * 零外部依赖、零网络请求（兼容 file:// 双击离线运行）
 */
(function (global) {
  "use strict";

  const analyticsState = {
    selectedCell: null, // { stageId, branchId, label }
    expandedFormulaId: null,
    sortMode: "hub", // hub | inDeg | outDeg | name
    glossaryOpen: false
  };

  function normDim(dim) {
    if (!dim) return "";
    return String(dim).replace(/\{([^}]+)\}/g, "$1").replace(/\s+/g, " ").trim();
  }

  function getConstantsData() {
    return global.FORMULA_CONSTANTS_DATA || { si_base_dimensions: [], derived_dimensions: [], constants: [] };
  }

  function computeNiceAxis(maxVal, targetTicks) {
    const ticksCount = targetTicks || 4;
    const rawMax = Math.max(1, Number(maxVal) || 1);
    const roughStep = rawMax / ticksCount;
    const mag = Math.pow(10, Math.floor(Math.log10(roughStep)));
    const norm = roughStep / mag;
    let niceNorm = 1;
    if (norm <= 1) niceNorm = 1;
    else if (norm <= 2) niceNorm = 2;
    else if (norm <= 5) niceNorm = 5;
    else niceNorm = 10;
    const step = Math.max(1, niceNorm * mag);
    const niceMax = Math.ceil(rawMax / step) * step;
    const ticks = [];
    for (let v = 0; v <= niceMax + 1e-9; v += step) {
      ticks.push(Math.round(v * 100) / 100);
    }
    return { max: niceMax, step, ticks };
  }

  function buildDegreeMaps(formulas, derivations) {
    const inMap = {};
    const outMap = {};
    const l3CountMap = {};
    formulas.forEach(f => {
      inMap[f.id] = 0;
      outMap[f.id] = 0;
      l3CountMap[f.id] = 0;
    });
    derivations.forEach(d => {
      const hasL3 = Boolean(d.levels && Array.isArray(d.levels.L3_detailed) && d.levels.L3_detailed.length > 0);
      if (d.to_formula_id && inMap[d.to_formula_id] !== undefined) {
        inMap[d.to_formula_id] += (d.from_formula_ids || []).length;
        if (hasL3) l3CountMap[d.to_formula_id] += 1;
      }
      (d.from_formula_ids || []).forEach(fid => {
        if (outMap[fid] !== undefined) {
          outMap[fid] += 1;
          if (hasL3) l3CountMap[fid] += 1;
        }
      });
    });
    return { inMap, outMap, l3CountMap };
  }

  function mapTopicToBranch(taxonomy) {
    const map = {};
    const branches = [];
    (taxonomy.disciplines || []).forEach(d => {
      (d.branches || []).forEach(b => {
        branches.push({ id: b.id, label: b.label, discId: d.id, discLabel: d.label });
        (b.topics || []).forEach(t => {
          (t.raw_topics || [t.id]).forEach(rt => {
            map[rt] = b.id;
          });
        });
      });
    });
    return { topicToBranch: map, branches };
  }

  function getFormulaBranches(f, topicToBranch) {
    const set = new Set();
    const topics = (f.taxonomy && f.taxonomy.topics) || [];
    topics.forEach(t => {
      if (topicToBranch[t]) set.add(topicToBranch[t]);
    });
    return Array.from(set);
  }

  function findDimRecord(query) {
    const cdata = getConstantsData();
    const qDim = normDim(query.dimension);
    const qUnit = (query.si_unit || "").trim();
    const qKind = (query.quantity_kind || "").trim();

    let dimRec = null;
    if (qDim) {
      dimRec = (cdata.derived_dimensions || []).find(d =>
        normDim(d.dimension) === qDim ||
        (d.aliases || []).some(a => normDim(a) === qDim)
      );
    }
    if (!dimRec && qUnit) {
      dimRec = (cdata.derived_dimensions || []).find(d => (d.si_units || []).includes(qUnit));
    }
    if (!dimRec && qKind) {
      dimRec = (cdata.derived_dimensions || []).find(d => (d.quantity_kinds || []).includes(qKind));
    }

    const baseDims = (cdata.si_base_dimensions || []).filter(b =>
      (qDim && qDim.includes(b.symbol)) ||
      (qKind && (b.quantity_kinds || []).includes(qKind)) ||
      (qUnit && b.si_unit === qUnit)
    );

    const matchedConstants = (cdata.constants || []).filter(c => {
      if (qDim && normDim(c.dimension) === qDim) return true;
      if (qUnit && c.si_unit === qUnit) return true;
      if (qKind && (c.quantity_kinds || []).includes(qKind)) return true;
      if (dimRec && (c.quantity_kinds || []).some(k => (dimRec.quantity_kinds || []).includes(k))) return true;
      return false;
    });

    return { dimRec, baseDims, matchedConstants, qDim, qUnit, qKind };
  }

  function openConstantDimModal(query, ctx) {
    const modal = document.getElementById("constantDimModal");
    const body = document.getElementById("constantDimModalBody");
    const titleEl = document.getElementById("constantDimModalTitle");
    if (!modal || !body) return;

    const { dimRec, baseDims, matchedConstants, qDim, qUnit, qKind } = findDimRecord(query || {});
    const esc = ctx.escapeHTML;
    const renderMath = ctx.renderMathHTML;

    const titleText = dimRec
      ? `物理量纲与常数联动 · ${dimRec.name}（${dimRec.dimension}）`
      : `物理量纲与常数速查 · ${qDim || qUnit || qKind || "SI 基准"}`;
    if (titleEl) titleEl.textContent = titleText;

    // 匹配全库同量纲/同量类公式
    const relatedFormulas = (ctx.formulas || []).filter(f =>
      (f.variables || []).some(v => {
        if (qDim && normDim(v.dimension) === qDim) return true;
        if (qKind && v.quantity_kind === qKind) return true;
        if (qUnit && v.si_unit === qUnit) return true;
        return false;
      })
    );

    const dimHtml = dimRec ? `
      <div class="const-card">
        <div class="const-card-head">
          <strong>${esc(dimRec.name)}</strong>
          <span class="chip">量纲：<code>${esc(dimRec.dimension)}</code></span>
          <span class="chip">常用单位：${esc((dimRec.si_units || []).join(" / "))}</span>
        </div>
        <div class="const-meta">换算关系：${esc(dimRec.conversion || "SI 导出基准")}</div>
        <div class="const-note">${esc(dimRec.note || "")}</div>
      </div>
    ` : `<div class="const-note">未命中预设导出量纲，已按 SI 基本量纲与关联公式展示。</div>`;

    const baseHtml = baseDims.length ? `
      <div class="section-label">涉及 SI 基本量纲</div>
      <div class="const-grid">
        ${baseDims.map(b => `
          <div class="const-mini-card">
            <div><strong>${esc(b.symbol)} · ${esc(b.name)}</strong>（${esc(b.si_unit)} / ${esc(b.unit_name)}）</div>
            <div class="const-note">${esc(b.definition)}</div>
          </div>
        `).join("")}
      </div>
    ` : "";

    const constHtml = matchedConstants.length ? `
      <div class="section-label">关联物理基本常数（CODATA 2022）</div>
      <div class="const-grid">
        ${matchedConstants.map(c => `
          <div class="const-mini-card">
            <div class="const-card-head">
              <strong>${esc(c.name)}</strong>
              <span class="chip">${c.exact ? "定义精确值" : "实验测定值"}</span>
            </div>
            <div class="const-math">${renderMath(c.latex)}</div>
            <div class="const-note">${esc(c.summary)}</div>
          </div>
        `).join("")}
      </div>
    ` : `<div class="section-label">关联物理基本常数</div><div class="const-note">该纯数学/无量纲量无特定绑定物理常数；可在分析台查看全部 12 项 CODATA 常数。</div>`;

    const relHtml = `
      <div class="section-label">全库同量纲 / 同量类公式（共 ${relatedFormulas.length} 项）</div>
      <div class="const-formula-chips">
        ${relatedFormulas.slice(0, 36).map(f => `
          <button type="button" class="dock-chip" onclick="closeConstantDimModal(); jumpToFormula('${f.id}')" title="${esc(f.name)}">
            <span class="dock-chip-label">${esc(f.name)}</span>
          </button>
        `).join("") || '<span class="dock-empty">暂无同量纲公式</span>'}
      </div>
    `;

    body.innerHTML = `${dimHtml}${baseHtml}${constHtml}${relHtml}`;
    modal.classList.add("open");
  }

  function closeConstantDimModal() {
    const modal = document.getElementById("constantDimModal");
    if (modal) modal.classList.remove("open");
  }

  function renderGlossaryDrawerHTML() {
    const kinds = [
      ["formula", "公式", "刻画变量之间定量函数或代数关系的表达式，如欧姆定律、二次求根公式。"],
      ["definition", "定义", "引入新概念或记号的基础约定，是推导链的起点之一，如导数定义、条件概率。"],
      ["theorem", "定理", "由公理与前置命题经严格逻辑证明得到的结论，如中心极限定理、微积分基本定理。"],
      ["law", "定律", "经实验归纳并在特定尺度内普适成立的自然规律，如牛顿第二定律、能量守恒定律。"],
      ["axiom", "公理", "学科公理化体系中无需再证的底层出发点，如概率公理化体系。"],
      ["inequality", "不等式", "刻画上下界、收敛控制与极值估计的核心工具，如基本不等式、柯西-施瓦茨不等式。"],
      ["distribution", "分布", "随机变量的概率律模型，如正态分布、泊松分布、卡方分布。"]
    ];
    const rels = [
      ["derives_to", "推导得出", "由一个或多个前置对象经代数变形、微积分或逻辑推理严格推出目标对象。"],
      ["generalizes", "推广为", "放宽适用条件或提升维度，将低阶结论升维为更一般的框架（如勾股定理 → 余弦定理）。"],
      ["special_case_of", "特例化", "在更一般定理中代入特定参数或边界条件得到的常见特例。"],
      ["equivalent_to", "等价变形", "互为充要条件或同一规律在不同坐标系/变量下的等价写法（紫色虚线）。"],
      ["dual_of", "对偶关系", "结构对称、角色互换的深层映射关系（紫色虚线，如特征函数与分布）。"],
      ["applies_in", "典型应用", "将数学工具或上游规律直接实例化到具体物理/统计/工程场景。"],
      ["simplifies", "化简计算", "不改变本质前提，但显著降低运算复杂度的恒等变换（如降幂公式）。"],
      ["counterexample_to", "反例/失效边界", "指出某定理在缺失关键前提时不再成立的经典反例（如柯西分布无期望）。"]
    ];
    return `
      <div class="glossary-inner">
        <div class="glossary-header">
          <div>
            <strong>数理符号与推导关系口径速查</strong>
            <span class="glossary-sub">快速理解 7 类知识对象、8 类推导边及「适用条件 / 失效边界」读图口径</span>
          </div>
          <button type="button" class="mini-btn" onclick="toggleGlossaryDrawer(false)">收起</button>
        </div>
        <div class="glossary-cols">
          <div>
            <div class="glossary-col-title">7 类广义知识对象</div>
            <div class="glossary-list">
              ${kinds.map(([k, lbl, desc]) => `<div class="glossary-item"><span class="chip">${lbl}</span><span>${desc}</span></div>`).join("")}
            </div>
          </div>
          <div>
            <div class="glossary-col-title">8 类推导与关联边</div>
            <div class="glossary-list">
              ${rels.map(([k, lbl, desc]) => `<div class="glossary-item"><span class="chip">${lbl}</span><span>${desc}</span></div>`).join("")}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function toggleGlossaryDrawer(forceState) {
    const el = document.getElementById("glossaryDrawer");
    const btn = document.getElementById("glossaryToggleBtn");
    if (!el) return;
    const next = typeof forceState === "boolean" ? forceState : !analyticsState.glossaryOpen;
    analyticsState.glossaryOpen = next;
    if (next && !el.dataset.rendered) {
      el.innerHTML = renderGlossaryDrawerHTML();
      el.dataset.rendered = "1";
    }
    el.classList.toggle("open", next);
    if (btn) btn.classList.toggle("active", next);
  }

  // ==================== 推导链 Markdown 讲义导出（前置依赖 Kahn 拓扑排序） ====================
  function buildUpstreamTopoOrder(targetId, formulas, derivations, formulaById) {
    const incomingByTarget = {};
    derivations.forEach(d => {
      if (!d.to_formula_id) return;
      if (d.relation_type === "counterexample_to") return;
      if (!incomingByTarget[d.to_formula_id]) incomingByTarget[d.to_formula_id] = [];
      incomingByTarget[d.to_formula_id].push(d);
    });

    // 反向 BFS 收集上游前置集合（上限 40 节点防止全图爆炸）
    const visited = new Set([targetId]);
    const queue = [targetId];
    const subDerivs = [];
    const seenDeriv = new Set();

    while (queue.length > 0 && visited.size < 40) {
      const cur = queue.shift();
      const inc = incomingByTarget[cur] || [];
      for (const d of inc) {
        if (!seenDeriv.has(d.id)) {
          seenDeriv.add(d.id);
          subDerivs.push(d);
        }
        for (const src of (d.from_formula_ids || [])) {
          if (formulaById[src] && !visited.has(src)) {
            visited.add(src);
            queue.push(src);
          }
        }
      }
    }

    // 在 visited 子图内执行 Kahn 拓扑排序（确保前置在先，targetId 置底）
    const nodes = Array.from(visited);
    const adj = {};
    const indeg = {};
    nodes.forEach(id => { adj[id] = new Set(); indeg[id] = 0; });
    subDerivs.forEach(d => {
      const to = d.to_formula_id;
      if (!visited.has(to)) return;
      (d.from_formula_ids || []).forEach(src => {
        if (visited.has(src) && src !== to && !adj[src].has(to)) {
          adj[src].add(to);
          indeg[to] += 1;
        }
      });
    });

    const q = nodes.filter(id => indeg[id] === 0 && id !== targetId);
    const ordered = [];
    const inOrdered = new Set();
    while (q.length > 0) {
      const u = q.shift();
      ordered.push(u);
      inOrdered.add(u);
      adj[u].forEach(v => {
        indeg[v] -= 1;
        if (indeg[v] === 0 && v !== targetId && !inOrdered.has(v)) q.push(v);
      });
    }
    // 兜底处理潜在环路（如双向等价）
    nodes.forEach(id => {
      if (id !== targetId && !inOrdered.has(id)) {
        ordered.push(id);
        inOrdered.add(id);
      }
    });
    ordered.push(targetId);

    return { orderedIds: ordered, subDerivs };
  }

  function triggerBlobDownload(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportDerivationLectureMd(targetId, ctx) {
    const target = ctx.formulaById[targetId];
    if (!target) return;
    const { orderedIds, subDerivs } = buildUpstreamTopoOrder(targetId, ctx.formulas, ctx.derivations, ctx.formulaById);
    const stageLabels = ctx.stageLabels || {};
    const kindLabels = ctx.nodeKindLabels || {};

    const lines = [];
    lines.push(`# ${target.name} · 主题推导链讲义`);
    lines.push("");
    lines.push(`> 生成来源：数理知识图谱 · 动态视图引擎 | 目标对象 ID：\`${target.id}\` | 前置依赖拓扑链共 **${orderedIds.length}** 项`);
    lines.push("");
    lines.push("## 一、前置依赖拓扑顺序");
    lines.push("");
    orderedIds.forEach((id, idx) => {
      const f = ctx.formulaById[id];
      const mark = id === targetId ? "（目标对象）" : "";
      lines.push(`${idx + 1}. **${f.name}**${mark} — \`${f.id}\``);
    });
    lines.push("");
    lines.push("## 二、核心对象定义、表达式与适用条件");
    lines.push("");
    orderedIds.forEach((id, idx) => {
      const f = ctx.formulaById[id];
      const stages = ((f.taxonomy && f.taxonomy.education_stages) || []).map(s => stageLabels[s] || s).join(" / ");
      const conds = (f.conditions || []).join("；") || "无额外限制条件";
      lines.push(`### ${idx + 1}. ${f.name}（${kindLabels[f.node_kind] || "公式"} · ${stages || "通用"}）`);
      lines.push("");
      lines.push(`$$${(f.latex || "").trim()}$$`);
      lines.push("");
      if (f.statement) lines.push(`- **核心陈述**：${f.statement}`);
      lines.push(`- **适用条件**：${conds}`);
      if (Array.isArray(f.variables) && f.variables.length) {
        const varSummary = f.variables.map(v => `\`${v.symbol}\`（${v.name}${v.si_unit && v.si_unit !== "1" ? `，${v.si_unit}` : ""}）`).join("、");
        lines.push(`- **主要变量**：${varSummary}`);
      }
      if (f.intuition) lines.push(`- **直觉理解**：${f.intuition}`);
      lines.push("");
    });

    lines.push("## 三、分层推导步骤（L1 摘要 / L2 标准 / L3 详解与易错点）");
    lines.push("");
    const derivOrderIndex = {};
    orderedIds.forEach((id, i) => { derivOrderIndex[id] = i; });
    const sortedDerivs = subDerivs.slice().sort((a, b) => (derivOrderIndex[a.to_formula_id] || 0) - (derivOrderIndex[b.to_formula_id] || 0));

    if (!sortedDerivs.length) {
      lines.push("该对象为底层公理或基础定义，无上游前置推导边。");
    } else {
      sortedDerivs.forEach((d, idx) => {
        const fromNames = (d.from_formula_ids || []).map(id => (ctx.formulaById[id] ? ctx.formulaById[id].name : id)).join(" + ");
        const toName = ctx.formulaById[d.to_formula_id] ? ctx.formulaById[d.to_formula_id].name : d.to_formula_id;
        lines.push(`### 推导 ${idx + 1}：${fromNames} → ${toName}`);
        lines.push("");
        if (d.levels && d.levels.L1_summary) {
          lines.push(`- **L1 摘要**：${d.levels.L1_summary}`);
        }
        const steps = (d.levels && (d.levels.L3_detailed || d.levels.L2_standard)) || [];
        steps.forEach(st => {
          lines.push(`- **步骤 ${st.step || ""}**：$${st.latex || ""}$ — ${st.note || ""}`);
          if (st.pitfall) lines.push(`  - 易错提示：${st.pitfall}`);
        });
        lines.push("");
      });
    }

    const safeName = target.name.replace(/[\\/:*?"<>|\s]+/g, "_");
    triggerBlobDownload(lines.join("\n"), `${safeName}_推导链讲义.md`, "text/markdown;charset=utf-8");
    if (typeof ctx.showLocalToast === "function") {
      ctx.showLocalToast(`已导出「${target.name}」推导链 Markdown 讲义（含 ${orderedIds.length} 项拓扑依赖）`);
    }
  }

  function csvCell(val) {
    const s = String(val == null ? "" : val);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function exportFormulasCsv(ctx) {
    const list = (ctx.matchedFormulas && ctx.matchedFormulas.length) ? ctx.matchedFormulas : (ctx.formulas || []);
    const { inMap, outMap } = buildDegreeMaps(ctx.formulas || [], ctx.derivations || []);
    const stageLabels = ctx.stageLabels || {};
    const kindLabels = ctx.nodeKindLabels || {};

    const header = ["ID", "名称", "别名", "对象类型", "学段", "学科", "专题", "LaTeX", "变量数", "前置依赖数", "衍生辐射数", "适用条件", "出处"];
    const rows = [header.map(csvCell).join(",")];
    list.forEach(f => {
      const stages = ((f.taxonomy && f.taxonomy.education_stages) || []).map(s => stageLabels[s] || s).join("/");
      const discs = ((f.taxonomy && f.taxonomy.disciplines) || []).join("/");
      const topics = ((f.taxonomy && f.taxonomy.topics) || []).join("/");
      rows.push([
        f.id,
        f.name,
        (f.aliases || []).join(" / "),
        kindLabels[f.node_kind] || f.node_kind || "formula",
        stages,
        discs,
        topics,
        f.latex || "",
        (f.variables || []).length,
        inMap[f.id] || 0,
        outMap[f.id] || 0,
        (f.conditions || []).join("；"),
        (f.review && f.review.source) || ""
      ].map(csvCell).join(","));
    });

    const bom = "\uFEFF";
    triggerBlobDownload(bom + rows.join("\r\n"), `formula-graph-台账-${list.length}项.csv`, "text/csv;charset=utf-8");
    if (typeof ctx.showLocalToast === "function") {
      ctx.showLocalToast(`已导出公式台账 CSV（共 ${list.length} 项，UTF-8 BOM）`);
    }
  }

  // ==================== 分析台主视图渲染 ====================
  function renderAnalyticsView(ctx) {
    const container = document.getElementById("analyticsScroll");
    if (!container) return;

    const formulas = ctx.formulas || [];
    const derivations = ctx.derivations || [];
    const taxonomy = ctx.taxonomy || { stages: [], disciplines: [] };
    const esc = ctx.escapeHTML;
    const renderMath = ctx.renderMathHTML;
    const { inMap, outMap, l3CountMap } = buildDegreeMaps(formulas, derivations);
    const { topicToBranch, branches } = mapTopicToBranch(taxonomy);
    const stages = taxonomy.stages || [
      { id: "junior_high", label: "初中" },
      { id: "senior_high", label: "高中" },
      { id: "undergraduate", label: "大学" }
    ];
    const cdata = getConstantsData();

    // 统计 L3 覆盖率与枢纽数
    const totalL3 = derivations.filter(d => d.levels && Array.isArray(d.levels.L3_detailed) && d.levels.L3_detailed.length > 0).length;
    const l3Rate = derivations.length ? Math.round((totalL3 / derivations.length) * 100) : 0;
    const hubNodes = formulas.filter(f => (inMap[f.id] || 0) >= 2 && (outMap[f.id] || 0) >= 2);
    const dimLinkedVars = formulas.reduce((acc, f) => acc + (f.variables || []).filter(v => v.dimension || v.si_unit).length, 0);

    // 1. 构建学段 × 分支热力矩阵
    const activeBranches = branches.filter(b =>
      formulas.some(f => getFormulaBranches(f, topicToBranch).includes(b.id))
    );
    const matrixCounts = {};
    let maxCellCount = 1;
    stages.forEach(st => {
      activeBranches.forEach(br => {
        const list = formulas.filter(f =>
          ((f.taxonomy && f.taxonomy.education_stages) || []).includes(st.id) &&
          getFormulaBranches(f, topicToBranch).includes(br.id)
        );
        const key = `${st.id}::${br.id}`;
        matrixCounts[key] = list;
        if (list.length > maxCellCount) maxCellCount = list.length;
      });
    });

    const matrixHeader = `<tr><th>学段 \\ 分支</th>${activeBranches.map(b => `<th title="${esc(b.discLabel)} · ${esc(b.label)}">${esc(b.label.replace(/（.*?）/g, ""))}</th>`).join("")}</tr>`;
    const matrixRows = stages.map(st => {
      const cells = activeBranches.map(br => {
        const key = `${st.id}::${br.id}`;
        const list = matrixCounts[key] || [];
        const cnt = list.length;
        const ratio = cnt / maxCellCount;
        const level = cnt === 0 ? 0 : (ratio > 0.65 ? 4 : (ratio > 0.35 ? 3 : (ratio > 0.15 ? 2 : 1)));
        const isSel = analyticsState.selectedCell && analyticsState.selectedCell.stageId === st.id && analyticsState.selectedCell.branchId === br.id;
        return `<td class="heat-cell heat-l${level} ${isSel ? "selected" : ""}" onclick="window.FormulaAnalytics.selectMatrixCell('${st.id}','${br.id}','${esc(st.label)} · ${esc(br.label)}')" title="${esc(st.label)} × ${esc(br.label)}：${cnt} 项">${cnt || "·"}</td>`;
      }).join("");
      return `<tr><th>${esc(st.label)}</th>${cells}</tr>`;
    }).join("");

    // 2. 前提依赖度 × 衍生辐射力象限图（纯 SVG + computeNiceAxis）
    const maxIn = Math.max(4, ...formulas.map(f => inMap[f.id] || 0));
    const maxOut = Math.max(4, ...formulas.map(f => outMap[f.id] || 0));
    const xAxis = computeNiceAxis(maxIn, 4);
    const yAxis = computeNiceAxis(maxOut, 4);
    const svgW = 540, svgH = 290, padL = 44, padR = 20, padT = 20, padB = 34;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const sx = v => padL + (v / xAxis.max) * plotW;
    const sy = v => padT + plotH - (v / yAxis.max) * plotH;
    const midX = sx(Math.max(2, Math.round(xAxis.max * 0.35)));
    const midY = sy(Math.max(2, Math.round(yAxis.max * 0.35)));

    const discColor = (f) => {
      const d = (f.taxonomy && f.taxonomy.disciplines && f.taxonomy.disciplines[0]) || "mathematics";
      if (d === "physics") return "#059669";
      if (d === "chemistry") return "#d97706";
      return "#2563eb";
    };

    const gridLinesX = xAxis.ticks.map(t => `<line x1="${sx(t)}" y1="${padT}" x2="${sx(t)}" y2="${padT + plotH}" class="q-grid" /><text x="${sx(t)}" y="${padT + plotH + 15}" text-anchor="middle" class="q-tick">${t}</text>`).join("");
    const gridLinesY = yAxis.ticks.map(t => `<line x1="${padL}" y1="${sy(t)}" x2="${padL + plotW}" y2="${sy(t)}" class="q-grid" /><text x="${padL - 8}" y="${sy(t) + 4}" text-anchor="end" class="q-tick">${t}</text>`).join("");

    const pointsSvg = formulas.map(f => {
      const x = sx(inMap[f.id] || 0);
      const y = sy(outMap[f.id] || 0);
      const deg = (inMap[f.id] || 0) + (outMap[f.id] || 0);
      const r = Math.max(3.5, Math.min(8.5, 3 + deg * 0.45));
      const active = analyticsState.expandedFormulaId === f.id;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${active ? r + 2 : r}" fill="${discColor(f)}" fill-opacity="${active ? 1 : 0.72}" stroke="${active ? "#e11d48" : "#ffffff"}" stroke-width="${active ? 2 : 1}" class="q-dot" onclick="window.FormulaAnalytics.toggleExpandFormula('${f.id}')"><title>${esc(f.name)}｜前置 ${inMap[f.id] || 0} · 衍生 ${outMap[f.id] || 0}</title></circle>`;
    }).join("");

    // 标注 Top 5 枢纽节点名称
    const topHubs = formulas.slice().sort((a, b) => ((inMap[b.id] || 0) + (outMap[b.id] || 0)) - ((inMap[a.id] || 0) + (outMap[a.id] || 0))).slice(0, 5);
    const hubLabelsSvg = topHubs.map(f => {
      const x = sx(inMap[f.id] || 0);
      const y = sy(outMap[f.id] || 0) - 9;
      return `<text x="${Math.min(padL + plotW - 40, Math.max(padL + 30, x)).toFixed(1)}" y="${Math.max(padT + 10, y).toFixed(1)}" text-anchor="middle" class="q-hub-label">${esc(f.name.slice(0, 10))}</text>`;
    }).join("");

    // 3. 当前列表与整行通栏双栏展开抽屉
    let listFormulas = formulas.slice();
    if (analyticsState.selectedCell) {
      const key = `${analyticsState.selectedCell.stageId}::${analyticsState.selectedCell.branchId}`;
      listFormulas = (matrixCounts[key] || []).slice();
    }
    if (analyticsState.sortMode === "inDeg") listFormulas.sort((a, b) => (inMap[b.id] || 0) - (inMap[a.id] || 0));
    else if (analyticsState.sortMode === "outDeg") listFormulas.sort((a, b) => (outMap[b.id] || 0) - (outMap[a.id] || 0));
    else if (analyticsState.sortMode === "name") listFormulas.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    else listFormulas.sort((a, b) => ((inMap[b.id] || 0) + (outMap[b.id] || 0)) - ((inMap[a.id] || 0) + (outMap[a.id] || 0)));

    if (!analyticsState.expandedFormulaId && listFormulas.length) {
      analyticsState.expandedFormulaId = listFormulas[0].id;
    }

    const renderDualDrawer = (f) => {
      const relUp = derivations.filter(d => d.to_formula_id === f.id);
      const relDown = derivations.filter(d => (d.from_formula_ids || []).includes(f.id));
      const varsRows = (f.variables || []).map(v => {
        const clickable = Boolean(v.dimension || v.si_unit || v.quantity_kind);
        const dimBtn = clickable
          ? `<button type="button" class="dim-link-btn" onclick="window.FormulaAnalytics.openConstantDim({dimension:'${esc(v.dimension || "")}',si_unit:'${esc(v.si_unit || "")}',quantity_kind:'${esc(v.quantity_kind || "")}'})" title="点击联动查看物理常数与 SI 量纲">${esc(v.dimension || "-")} / ${esc(v.si_unit || "-")}</button>`
          : `${esc(v.dimension || "-")} / ${esc(v.si_unit || "-")}`;
        return `<tr><td>${renderMath(v.symbol)}</td><td>${esc(v.name)}</td><td>${dimBtn}</td></tr>`;
      }).join("");

      const derivSummary = relUp.concat(relDown).slice(0, 4).map(d => {
        const froms = (d.from_formula_ids || []).map(id => (ctx.formulaById[id] ? ctx.formulaById[id].name : id)).join(" + ");
        const toName = ctx.formulaById[d.to_formula_id] ? ctx.formulaById[d.to_formula_id].name : d.to_formula_id;
        return `<div class="dual-deriv-item"><strong>${esc(froms)} → ${esc(toName)}</strong><div>${esc((d.levels && d.levels.L1_summary) || "")}</div></div>`;
      }).join("") || '<div class="dock-empty">底层公理/独立定义，点击右侧聚焦查看全库图谱。</div>';

      return `
        <tr class="analytics-expand-row">
          <td colspan="6">
            <div class="dual-drawer">
              <div class="dual-col">
                <div class="dual-title">${esc(f.name)} · 核心表达式与量纲</div>
                <div class="dual-math">${renderMath(f.latex || "")}</div>
                <div class="dual-cond"><strong>适用条件：</strong>${esc((f.conditions || []).join("；") || "无额外限制")}</div>
                <table class="var-table" style="margin-top:8px;">
                  <thead><tr><th>符号</th><th>物理/数学量</th><th>量纲 / SI 单位（可点击联动）</th></tr></thead>
                  <tbody>${varsRows || '<tr><td colspan="3">无显式变量</td></tr>'}</tbody>
                </table>
              </div>
              <div class="dual-col">
                <div class="dual-title">L1/L2/L3 推导链摘要与快捷操作</div>
                ${derivSummary}
                <div class="meta-row" style="margin-top:10px;">
                  <button type="button" class="mini-btn primary" onclick="jumpToFormula('${f.id}')">在图谱中聚焦</button>
                  <button type="button" class="mini-btn" onclick="exportDerivationLectureMd('${f.id}')">导出推导讲义 (.md)</button>
                  <button type="button" class="mini-btn" onclick="copyFormulaCitation('${f.id}')">复制标准引用</button>
                </div>
              </div>
            </div>
          </td>
        </tr>
      `;
    };

    const tableRows = listFormulas.slice(0, 40).map(f => {
      const expanded = analyticsState.expandedFormulaId === f.id;
      const stagesTxt = ((f.taxonomy && f.taxonomy.education_stages) || []).map(s => (ctx.stageLabels && ctx.stageLabels[s]) || s).join("/");
      const row = `
        <tr class="analytics-row ${expanded ? "expanded" : ""}" onclick="window.FormulaAnalytics.toggleExpandFormula('${f.id}')">
          <td><strong>${esc(f.name)}</strong></td>
          <td>${esc((ctx.nodeKindLabels && ctx.nodeKindLabels[f.node_kind]) || f.node_kind)}</td>
          <td>${esc(stagesTxt)}</td>
          <td>${inMap[f.id] || 0}</td>
          <td>${outMap[f.id] || 0}</td>
          <td>${expanded ? "▾ 收起" : "▸ 展开双栏"}</td>
        </tr>
      `;
      return expanded ? row + renderDualDrawer(f) : row;
    }).join("");

    // 4. 物理常数速查条
    const constCards = (cdata.constants || []).map(c => `
      <div class="const-mini-card clickable" onclick="window.FormulaAnalytics.openConstantDim({dimension:'${esc(c.dimension)}',si_unit:'${esc(c.si_unit)}',quantity_kind:'${esc((c.quantity_kinds || [])[0] || "")}'})">
        <div class="const-card-head"><strong>${esc(c.name)}</strong><span class="chip">${esc(c.si_unit)}</span></div>
        <div class="const-math">${renderMath(c.latex)}</div>
      </div>
    `).join("");

    container.innerHTML = `
      <div class="analytics-wrap">
        <div class="analytics-kpi-row">
          <div class="kpi-card"><div class="kpi-val">${formulas.length}</div><div class="kpi-lbl">广义知识对象</div></div>
          <div class="kpi-card"><div class="kpi-val">${l3Rate}%</div><div class="kpi-lbl">L3 详推覆盖率 (${totalL3}/${derivations.length})</div></div>
          <div class="kpi-card"><div class="kpi-val">${hubNodes.length}</div><div class="kpi-lbl">高连通枢纽节点</div></div>
          <div class="kpi-card"><div class="kpi-val">${(cdata.constants || []).length} / ${dimLinkedVars}</div><div class="kpi-lbl">物理常数 / 量纲变量联动</div></div>
          <div class="kpi-actions">
            <button type="button" class="toggle-btn active" onclick="exportFormulasCsv()">导出台账 (.csv)</button>
            <button type="button" class="toggle-btn" onclick="toggleGlossaryDrawer()">口径速查</button>
          </div>
        </div>

        <div class="analytics-grid-2">
          <div class="analytics-panel">
            <div class="panel-head">
              <strong>学段 × 分支覆盖热力矩阵</strong>
              ${analyticsState.selectedCell ? `<button type="button" class="mini-btn" onclick="window.FormulaAnalytics.clearMatrixCell()">清除筛选（${esc(analyticsState.selectedCell.label)}）</button>` : '<span class="panel-hint">点击单元格联动筛选下方双栏台账</span>'}
            </div>
            <div class="matrix-scroll">
              <table class="heat-table">
                <thead>${matrixHeader}</thead>
                <tbody>${matrixRows}</tbody>
              </table>
            </div>
          </div>

          <div class="analytics-panel">
            <div class="panel-head">
              <strong>前提依赖度 × 衍生辐射力象限图</strong>
              <span class="panel-hint">蓝=数学 · 绿=物理 · 橙=化学（点击散点展开双栏）</span>
            </div>
            <svg class="quadrant-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="前提依赖度与衍生辐射力象限图">
              ${gridLinesX}
              ${gridLinesY}
              <line x1="${midX}" y1="${padT}" x2="${midX}" y2="${padT + plotH}" class="q-mid" />
              <line x1="${padL}" y1="${midY}" x2="${padL + plotW}" y2="${midY}" class="q-mid" />
              <text x="${padL + plotW - 6}" y="${padT + 14}" text-anchor="end" class="q-quad-lbl">跨学科枢纽</text>
              <text x="${padL + 6}" y="${padT + 14}" text-anchor="start" class="q-quad-lbl">公理/源头节点</text>
              <text x="${padL + plotW - 6}" y="${padT + plotH - 6}" text-anchor="end" class="q-quad-lbl">复合推导终点</text>
              <text x="${padL + plotW / 2}" y="${svgH - 4}" text-anchor="middle" class="q-axis-lbl">前置依赖度 (In-degree)</text>
              <text x="14" y="${padT + plotH / 2}" text-anchor="middle" transform="rotate(-90 14 ${padT + plotH / 2})" class="q-axis-lbl">衍生辐射力 (Out-degree)</text>
              ${pointsSvg}
              ${hubLabelsSvg}
            </svg>
          </div>
        </div>

        <div class="analytics-panel">
          <div class="panel-head">
            <strong>公式节点通栏双栏分析台（${listFormulas.length} 项${listFormulas.length > 40 ? "，展示前 40 项" : ""}）</strong>
            <div class="meta-row">
              <button type="button" class="mini-btn ${analyticsState.sortMode === "hub" ? "primary" : ""}" onclick="window.FormulaAnalytics.setSort('hub')">综合枢纽度</button>
              <button type="button" class="mini-btn ${analyticsState.sortMode === "inDeg" ? "primary" : ""}" onclick="window.FormulaAnalytics.setSort('inDeg')">按前置深度</button>
              <button type="button" class="mini-btn ${analyticsState.sortMode === "outDeg" ? "primary" : ""}" onclick="window.FormulaAnalytics.setSort('outDeg')">按辐射广度</button>
            </div>
          </div>
          <div class="matrix-scroll">
            <table class="analytics-table">
              <thead>
                <tr><th>名称</th><th>类型</th><th>学段</th><th>前置数</th><th>衍生数</th><th>双栏详情</th></tr>
              </thead>
              <tbody>${tableRows || '<tr><td colspan="6">当前筛选下暂无对象</td></tr>'}</tbody>
            </table>
          </div>
        </div>

        <div class="analytics-panel">
          <div class="panel-head">
            <strong>物理基本常数与 SI 量纲速查子库（CODATA 2022）</strong>
            <span class="panel-hint">点击任意常数卡片查看同量纲公式与单位换算</span>
          </div>
          <div class="const-grid">${constCards}</div>
        </div>
      </div>
    `;
  }

  global.FormulaAnalytics = {
    computeNiceAxis,
    normDim,
    buildUpstreamTopoOrder,
    renderAnalyticsView,
    openConstantDimModal,
    closeConstantDimModal,
    toggleGlossaryDrawer,
    exportDerivationLectureMd,
    exportFormulasCsv,
    selectMatrixCell(stageId, branchId, label) {
      analyticsState.selectedCell = { stageId, branchId, label };
      analyticsState.expandedFormulaId = null;
      if (typeof global.__refreshAnalytics === "function") global.__refreshAnalytics();
    },
    clearMatrixCell() {
      analyticsState.selectedCell = null;
      analyticsState.expandedFormulaId = null;
      if (typeof global.__refreshAnalytics === "function") global.__refreshAnalytics();
    },
    toggleExpandFormula(fid) {
      analyticsState.expandedFormulaId = analyticsState.expandedFormulaId === fid ? null : fid;
      if (typeof global.__refreshAnalytics === "function") global.__refreshAnalytics();
    },
    setSort(mode) {
      analyticsState.sortMode = mode;
      if (typeof global.__refreshAnalytics === "function") global.__refreshAnalytics();
    },
    openConstantDim(query) {
      if (typeof global.__openConstantDim === "function") global.__openConstantDim(query);
    }
  };
})(window);
