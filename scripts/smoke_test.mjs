#!/usr/bin/env node
/**
 * formula-graph P0+P1+P2 全量离线冒烟测试
 * 覆盖：骨架索引、学科/学段分片按需合并、16 桶 Base64-VLQ 倒排检索、分析台/常数联动、Kahn 拓扑排序与零 fetch 离线安全
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SITE_DIR = path.join(ROOT, "site");
const INDEX_HTML = path.join(SITE_DIR, "index.html");
const APP_CSS = path.join(SITE_DIR, "assets", "app.css");
const ANALYTICS_JS = path.join(SITE_DIR, "assets", "analytics.js");
const LOADER_JS = path.join(SITE_DIR, "assets", "search_loader.js");
const INDEX_JS = path.join(SITE_DIR, "data", "index.js");
const IDX_META_JS = path.join(SITE_DIR, "data", "idx", "meta.js");
const CONSTANTS_JS = path.join(SITE_DIR, "data", "constants.js");
const SW_JS = path.join(SITE_DIR, "sw.js");
const SHARDS_DIR = path.join(SITE_DIR, "data", "shards");
const IDX_DIR = path.join(SITE_DIR, "data", "idx");

const errors = [];
const checks = [];

function assert(cond, msg) {
  if (cond) checks.push(msg);
  else errors.push(msg);
}

// 1. 核心产物存在性
for (const f of [INDEX_HTML, APP_CSS, ANALYTICS_JS, LOADER_JS, INDEX_JS, IDX_META_JS, CONSTANTS_JS, SW_JS]) {
  assert(fs.existsSync(f), `存在文件 ${path.relative(ROOT, f)}`);
}
for (let i = 0; i < 16; i++) {
  assert(fs.existsSync(path.join(IDX_DIR, `b${i}.js`)), `存在 VLQ 倒排桶 data/idx/b${i}.js`);
}

const shardFiles = fs.existsSync(SHARDS_DIR) ? fs.readdirSync(SHARDS_DIR).filter(f => f.endsWith(".js")).sort() : [];
assert(shardFiles.length >= 4, `生成 ${shardFiles.length} 个学科×学段分片`);

const html = fs.readFileSync(INDEX_HTML, "utf-8");
const css = fs.readFileSync(APP_CSS, "utf-8");
const analyticsJs = fs.readFileSync(ANALYTICS_JS, "utf-8");
const loaderJs = fs.readFileSync(LOADER_JS, "utf-8");
const indexJs = fs.readFileSync(INDEX_JS, "utf-8");
const idxMetaJs = fs.readFileSync(IDX_META_JS, "utf-8");
const constantsJs = fs.readFileSync(CONSTANTS_JS, "utf-8");
const swJs = fs.readFileSync(SW_JS, "utf-8");

// 2. 离线零 fetch 与外链资源检查
assert(html.includes('href="./assets/app.css"'), "HTML 外链 ./assets/app.css");
assert(html.includes('src="./data/index.js"'), "HTML 外链轻量骨架 ./data/index.js");
assert(html.includes('src="./assets/search_loader.js"'), "HTML 外链 ./assets/search_loader.js");
assert(html.includes('src="./data/constants.js"'), "HTML 外链 ./data/constants.js");
assert(html.includes('src="./assets/analytics.js"'), "HTML 外链 ./assets/analytics.js");
assert(!/<style[\s>]/i.test(html), "HTML 无残留内联 <style> 块");
assert(!/\bfetch\s*\(/.test(html), "HTML 零 fetch() 调用（file:// 离线安全）");
assert(!/\bfetch\s*\(/.test(analyticsJs), "analytics.js 零 fetch() 调用");
assert(!/\bfetch\s*\(/.test(loaderJs), "search_loader.js 零 fetch() 调用");
assert(swJs.includes("formula-graph-pwa-v5"), "SW 缓存版本已升级至 v5");
assert(swJs.includes("./data/index.js") && swJs.includes("./assets/search_loader.js"), "SW 预缓存骨架索引与分片加载器");

// 3. 体积预算检查
const indexKb = Buffer.byteLength(indexJs, "utf-8") / 1024;
assert(indexKb <= 250, `骨架 data/index.js 体积合规 (${indexKb.toFixed(1)} KB <= 250 KB)`);
for (const sf of shardFiles) {
  const kb = fs.statSync(path.join(SHARDS_DIR, sf)).size / 1024;
  assert(kb <= 500, `分片 ${sf} 体积合规 (${kb.toFixed(1)} KB <= 500 KB)`);
}

// 4. VM 沙箱完整回放：骨架 + search_loader + 全部分片合并 + 16 桶 VLQ 倒排检索
const sandbox = { window: {} };
sandbox.window = sandbox;
vm.runInNewContext(indexJs, sandbox, { filename: "index.js" });
vm.runInNewContext(idxMetaJs, sandbox, { filename: "meta.js" });
vm.runInNewContext(constantsJs, sandbox, { filename: "constants.js" });
vm.runInNewContext(loaderJs, sandbox, { filename: "search_loader.js" });
vm.runInNewContext(analyticsJs, sandbox, { filename: "analytics.js" });

const idxPayload = sandbox.window.FORMULA_GRAPH_INDEX;
const g = idxPayload && idxPayload.graph;
const FSL = sandbox.window.FormulaSearchLoader;
const FA = sandbox.window.FormulaAnalytics;
const meta = sandbox.window.FORMULA_IDX_META;

assert(Boolean(g && g.formulas.length === 237 && g.derivations.length === 238), `骨架索引规模正确 (${g?.formulas?.length}/${g?.derivations?.length})`);
assert(Boolean(meta && meta.buckets === 16 && meta.total_terms > 1000), `VLQ 元数据正常 (${meta?.total_terms} 词条 / 16 桶)`);

const formulaById = Object.fromEntries(g.formulas.map(f => [f.id, f]));
const derivById = Object.fromEntries(g.derivations.map(d => [d.id, d]));
FSL.bindGraph({ formulaById, derivById, docIndex: idxPayload.doc_index, shardManifest: idxPayload.shard_manifest });

// 注册全部分片，验证 variables 与 L3_detailed 完整还原
for (const sf of shardFiles) {
  vm.runInNewContext(fs.readFileSync(path.join(SHARDS_DIR, sf), "utf-8"), sandbox, { filename: sf });
}
const varsRestored = g.formulas.filter(f => Array.isArray(f.variables) && f.variables.length > 0).length;
const l3Restored = g.derivations.filter(d => d.levels && Array.isArray(d.levels.L3_detailed) && d.levels.L3_detailed.length > 0).length;
assert(varsRestored >= 200, `分片合并还原变量定义 (${varsRestored}/237 节点含变量)`);
assert(l3Restored >= 200, `分片合并还原 L3 详推 (${l3Restored}/238 推导边含 L3)`);

// 注册全部 16 桶 VLQ 倒排索引并校验检索召回
for (let i = 0; i < 16; i++) {
  vm.runInNewContext(fs.readFileSync(path.join(IDX_DIR, `b${i}.js`), "utf-8"), sandbox, { filename: `b${i}.js` });
}
for (const q of ["欧姆", "勾股", "正态分布", "cauchy"]) {
  const res = FSL.searchLoadedBucketsSync(q);
  const hitCount = Object.keys(res.scores).length;
  assert(hitCount >= 1 && res.missingBuckets.length === 0, `16 桶 VLQ 倒排检索「${q}」命中 ${hitCount} 项`);
}

// 校验 Kahn 拓扑排序与 computeNiceAxis
const targetSample = g.formulas.find(f => g.derivations.some(d => d.to_formula_id === f.id && (d.from_formula_ids || []).length >= 2)) || g.formulas[0];
const topo = FA.buildUpstreamTopoOrder(targetSample.id, g.formulas, g.derivations, formulaById);
assert(topo.orderedIds[topo.orderedIds.length - 1] === targetSample.id && topo.orderedIds.length >= 2, `Kahn 拓扑排序正确 (${topo.orderedIds.length} 项)`);
assert(FA.computeNiceAxis(13, 4).max >= 13, "computeNiceAxis 正常");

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

if (errors.length > 0) {
  console.error("❌ formula-graph P2 smoke test FAILED:");
  for (const e of errors) console.error("  -", e);
  process.exit(1);
}

console.log(`✅ formula-graph P2 smoke test PASS (${checks.length} checks passed, ${shardFiles.length} shards, ${meta.total_terms} VLQ terms)`);
