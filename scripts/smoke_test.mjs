#!/usr/bin/env node
/**
 * formula-graph P0+P1 离线冒烟测试（零浏览器依赖，覆盖 DOM 锚点、双主题、暂留导航栏、分析台、常数联动、Kahn 拓扑排序与离线零 fetch）
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SITE_DIR = path.join(ROOT, "site");
const INDEX_HTML = path.join(SITE_DIR, "index.html");
const APP_CSS = path.join(SITE_DIR, "assets", "app.css");
const ANALYTICS_JS = path.join(SITE_DIR, "assets", "analytics.js");
const GRAPH_JS = path.join(SITE_DIR, "data", "graph-data.js");
const CONSTANTS_JS = path.join(SITE_DIR, "data", "constants.js");
const SW_JS = path.join(SITE_DIR, "sw.js");

const errors = [];
const checks = [];

function assert(cond, msg) {
  if (cond) checks.push(msg);
  else errors.push(msg);
}

// 1. 文件存在性
for (const f of [INDEX_HTML, APP_CSS, ANALYTICS_JS, GRAPH_JS, CONSTANTS_JS, SW_JS]) {
  assert(fs.existsSync(f), `存在文件 ${path.relative(ROOT, f)}`);
}

const html = fs.readFileSync(INDEX_HTML, "utf-8");
const css = fs.readFileSync(APP_CSS, "utf-8");
const analyticsJs = fs.readFileSync(ANALYTICS_JS, "utf-8");
const graphJs = fs.readFileSync(GRAPH_JS, "utf-8");
const constantsJs = fs.readFileSync(CONSTANTS_JS, "utf-8");
const swJs = fs.readFileSync(SW_JS, "utf-8");

// 2. P0 + P1 离线与资源拆分检查
assert(html.includes('href="./assets/app.css"'), "HTML 外链 ./assets/app.css");
assert(html.includes('src="./data/constants.js"'), "HTML 外链 ./data/constants.js");
assert(html.includes('src="./assets/analytics.js"'), "HTML 外链 ./assets/analytics.js");
assert(!/<style[\s>]/i.test(html), "HTML 无残留内联 <style> 块");
assert(!/\bfetch\s*\(/.test(html), "HTML 零 fetch() 调用（file:// 离线安全）");
assert(!/\bfetch\s*\(/.test(analyticsJs), "analytics.js 零 fetch() 调用（file:// 离线安全）");
assert(html.includes('id="uiSprite"'), "HTML 包含统一 SVG Sprite (#uiSprite)");
assert(html.includes('id="themeToggleBtn"'), "HTML 包含浅/深主题切换按钮 (#themeToggleBtn)");
assert(html.includes('id="siteNavDock"'), "HTML 包含全局暂留导航栏 (#siteNavDock)");
assert(html.includes('id="glossaryToggleBtn"'), "HTML 包含口径速查按钮 (#glossaryToggleBtn)");
assert(html.includes('id="glossaryDrawer"'), "HTML 包含口径速查折叠抽屉 (#glossaryDrawer)");
assert(html.includes('id="analyticsModeBtn"'), "HTML 包含分析台视角按钮 (#analyticsModeBtn)");
assert(html.includes('id="analyticsScroll"'), "HTML 包含分析台容器 (#analyticsScroll)");
assert(html.includes('id="constantDimModal"'), "HTML 包含物理常数与量纲联动弹窗 (#constantDimModal)");
assert(html.includes("copyFormulaLatex("), "HTML 包含一键复制 LaTeX 逻辑");
assert(html.includes("copyFormulaCitation("), "HTML 包含一键复制标准引用逻辑");
assert(html.includes("exportDerivationLectureMd("), "HTML 包含推导链 Markdown 讲义导出入口");
assert(html.includes("exportFormulasCsv("), "HTML 包含公式台账 CSV 导出入口");
assert(html.includes("initTouchGestures"), "HTML 包含移动端单指平移/双指缩放手势初始化");

// 3. CSS & SW 检查
assert(css.includes('[data-theme="dark"]'), "CSS 包含深色主题变量与覆写");
assert(css.includes(".site-nav-dock"), "CSS 包含全局暂留导航栏样式");
assert(css.includes(".analytics-scroll"), "CSS 包含分析台布局样式");
assert(css.includes(".dual-drawer"), "CSS 包含整行通栏双栏展开抽屉样式");
assert(css.includes(".glossary-drawer"), "CSS 包含口径速查抽屉样式");
assert(swJs.includes("./assets/app.css"), "SW 预缓存包含 ./assets/app.css");
assert(swJs.includes("./assets/analytics.js"), "SW 预缓存包含 ./assets/analytics.js");
assert(swJs.includes("./data/constants.js"), "SW 预缓存包含 ./data/constants.js");
assert(swJs.includes("formula-graph-pwa-v4"), "SW 缓存版本已升级至 v4");

// 4. VM 沙箱执行 graph-data.js + constants.js + analytics.js 并校验算法不变量
const sandbox = { window: {} };
sandbox.window = sandbox;
vm.runInNewContext(graphJs, sandbox, { filename: "graph-data.js" });
vm.runInNewContext(constantsJs, sandbox, { filename: "constants.js" });
vm.runInNewContext(analyticsJs, sandbox, { filename: "analytics.js" });

const payload = sandbox.window.FORMULA_GRAPH_DATA;
const g = payload && payload.graph;
const cdata = sandbox.window.FORMULA_CONSTANTS_DATA;
const FA = sandbox.window.FormulaAnalytics;

assert(Boolean(g && Array.isArray(g.formulas) && Array.isArray(g.derivations)), "graph-data.js 正确挂载 window.FORMULA_GRAPH_DATA.graph");
assert(g && g.formulas.length === 237, `节点数正确 (${g?.formulas?.length ?? 0} === 237)`);
assert(g && g.derivations.length === 238, `推导边数正确 (${g?.derivations?.length ?? 0} === 238)`);
assert(Boolean(cdata && Array.isArray(cdata.constants) && cdata.constants.length >= 12), `constants.js 挂载 ${cdata?.constants?.length ?? 0} 项物理常数`);
assert(Boolean(FA && typeof FA.computeNiceAxis === "function" && typeof FA.buildUpstreamTopoOrder === "function"), "analytics.js 正确暴露 FormulaAnalytics API");

// 校验 computeNiceAxis 与 Kahn 前置拓扑排序不变量
const axis = FA.computeNiceAxis(13, 4);
assert(axis.max >= 13 && axis.ticks.length >= 3, `computeNiceAxis 输出整洁刻度 (max=${axis.max}, ticks=${axis.ticks.join(",")})`);

const formulaById = Object.fromEntries(g.formulas.map(f => [f.id, f]));
const targetSample = g.formulas.find(f => g.derivations.some(d => d.to_formula_id === f.id && (d.from_formula_ids || []).length >= 2)) || g.formulas[0];
const topo = FA.buildUpstreamTopoOrder(targetSample.id, g.formulas, g.derivations, formulaById);
assert(topo.orderedIds[topo.orderedIds.length - 1] === targetSample.id, `Kahn 拓扑排序目标节点置底 (${targetSample.id})`);
assert(topo.orderedIds.length >= 2, `Kahn 拓扑排序正确回溯前置依赖 (${topo.orderedIds.length} 项)`);
assert(analyticsJs.includes("\\uFEFF"), "CSV 导出包含 UTF-8 BOM 头");

// 5. 内联脚本语法检查
const scriptRegex = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
let match;
let inlineCount = 0;
while ((match = scriptRegex.exec(html)) !== null) {
  const code = match[1].trim();
  if (!code) continue;
  inlineCount += 1;
  try {
    new vm.Script(code, { filename: `inline-script-${inlineCount}.js` });
    checks.push(`内联脚本 #${inlineCount} 语法通过`);
  } catch (err) {
    errors.push(`内联脚本 #${inlineCount} 语法错误: ${err.message}`);
  }
}
assert(inlineCount >= 1, `检测到 ${inlineCount} 个内联脚本块`);

if (errors.length > 0) {
  console.error("❌ formula-graph smoke test FAILED:");
  for (const e of errors) console.error("  -", e);
  process.exit(1);
}

console.log(`✅ formula-graph smoke test PASS (${checks.length} checks passed, ${g.formulas.length} nodes / ${g.derivations.length} edges / ${cdata.constants.length} constants)`);
