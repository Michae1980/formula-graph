#!/usr/bin/env node
/**
 * formula-graph P0 离线冒烟测试（零浏览器依赖，覆盖 DOM 锚点、双主题、暂留导航栏、SVG Sprite、离线零 fetch）
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SITE_DIR = path.join(ROOT, "site");
const INDEX_HTML = path.join(SITE_DIR, "index.html");
const APP_CSS = path.join(SITE_DIR, "assets", "app.css");
const GRAPH_JS = path.join(SITE_DIR, "data", "graph-data.js");
const SW_JS = path.join(SITE_DIR, "sw.js");

const errors = [];
const checks = [];

function assert(cond, msg) {
  if (cond) {
    checks.push(msg);
  } else {
    errors.push(msg);
  }
}

// 1. 文件存在性
for (const f of [INDEX_HTML, APP_CSS, GRAPH_JS, SW_JS]) {
  assert(fs.existsSync(f), `存在文件 ${path.relative(ROOT, f)}`);
}

const html = fs.readFileSync(INDEX_HTML, "utf-8");
const css = fs.readFileSync(APP_CSS, "utf-8");
const graphJs = fs.readFileSync(GRAPH_JS, "utf-8");
const swJs = fs.readFileSync(SW_JS, "utf-8");

// 2. 离线与资源拆分检查
assert(html.includes('href="./assets/app.css"'), "HTML 外链 ./assets/app.css");
assert(!/<style[\s>]/i.test(html), "HTML 无残留内联 <style> 块");
assert(!/\bfetch\s*\(/.test(html), "HTML 零 fetch() 调用（file:// 离线安全）");
assert(html.includes('id="uiSprite"'), "HTML 包含统一 SVG Sprite (#uiSprite)");
assert(html.includes('id="themeToggleBtn"'), "HTML 包含浅/深主题切换按钮 (#themeToggleBtn)");
assert(html.includes('id="siteNavDock"'), "HTML 包含全局暂留导航栏 (#siteNavDock)");
assert(html.includes('id="dockBackBtn"'), "HTML 包含返回栈按钮 (#dockBackBtn)");
assert(html.includes('id="dockPinBtn"'), "HTML 包含固定当前节点按钮 (#dockPinBtn)");
assert(html.includes('id="dockPinnedList"'), "HTML 包含固定核心节点列表 (#dockPinnedList)");
assert(html.includes('id="dockRecentList"'), "HTML 包含最近浏览列表 (#dockRecentList)");
assert(html.includes("copyFormulaLatex("), "HTML 包含一键复制 LaTeX 逻辑");
assert(html.includes("copyFormulaCitation("), "HTML 包含一键复制标准引用逻辑");
assert(html.includes("initTouchGestures"), "HTML 包含移动端单指平移/双指缩放手势初始化");

// 3. CSS 双主题、KaTeX、SVG 连线与移动端检查
assert(css.includes('[data-theme="dark"]'), "CSS 包含深色主题变量与覆写");
assert(css.includes(".site-nav-dock"), "CSS 包含全局暂留导航栏样式");
assert(css.includes(".ui-icon"), "CSS 包含统一 SVG Sprite 图标样式");
assert(css.includes(".katex"), "CSS 包含 KaTeX 深色主题适配");
assert(css.includes("#arrow-default"), "CSS 包含 SVG 箭头深色主题适配");

// 4. Service Worker 检查
assert(swJs.includes("./assets/app.css"), "SW 预缓存包含 ./assets/app.css");
assert(swJs.includes("formula-graph-pwa-v3"), "SW 缓存版本已升级至 v3");

// 5. 数据包与内联脚本语法检查（VM 沙箱执行 graph-data.js）
const sandbox = { window: {} };
vm.runInNewContext(graphJs, sandbox, { filename: "graph-data.js" });
const payload = sandbox.window.FORMULA_GRAPH_DATA;
const g = payload && payload.graph;
assert(Boolean(g && Array.isArray(g.formulas) && Array.isArray(g.derivations)), "graph-data.js 正确挂载 window.FORMULA_GRAPH_DATA.graph");
assert(g && g.formulas.length === 237, `节点数正确 (${g?.formulas?.length ?? 0} === 237)`);
assert(g && g.derivations.length === 238, `推导边数正确 (${g?.derivations?.length ?? 0} === 238)`);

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

console.log(`✅ formula-graph smoke test PASS (${checks.length} checks passed, ${g.formulas.length} nodes / ${g.derivations.length} edges)`);
