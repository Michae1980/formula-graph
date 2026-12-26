#!/usr/bin/env python3
"""
公式知识图谱数据包自动化校验脚本（validate.py）

功能：
1. Schema 格式与字段枚举校验（零依赖内置校验；若本机安装 jsonschema 则同步执行 Draft 2020-12 校验）
2. 悬空引用校验（from_formula_ids / to_formula_id / cited_formula_ids）
3. 多级推导完整性校验（L1_summary / L2_standard / L3_detailed 及步骤连续性）
4. 图连通性与孤立节点检测（入度、出度、连通分量统计）
5. 跨数据包全局 ID 冲突检测
"""

from __future__ import annotations

import json
import re
import sys
from collections import defaultdict, deque
from pathlib import Path
from typing import Any

# 允许的枚举值（与 schema/formula-graph.v1.schema.json 保持一致）
VALID_DISCIPLINES = {"mathematics", "physics", "chemistry", "statistics", "computer_science"}
VALID_STAGES = {"junior_high", "senior_high", "undergraduate", "graduate"}
VALID_NODE_KINDS = {"axiom", "definition", "distribution", "theorem", "law", "inequality", "formula"}
VALID_MATH_TYPES = {"scalar", "angle", "vector", "matrix", "function", "set", "constant"}
VALID_REVIEW_STATUS = {"draft", "ai_reviewed", "human_verified"}
VALID_RELATION_TYPES = {
    "derives_to",
    "special_case_of",
    "generalizes",
    "equivalent_to",
    "simplifies",
    "applies_in",
    "counterexample_to",
    "dual_of",
}
VALID_DEP_SITES = {"definition_level", "proof_level", "application_level"}

RE_SEMVER = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")
RE_DATE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
RE_FORMULA_ID = re.compile(r"^[a-z]+\.[a-z0-9_]+\.[a-z0-9_]+$")
RE_DERIV_ID = re.compile(r"^deriv\.[a-z0-9_]+\.[a-z0-9_]+$")


def validate_steps(
    steps: Any,
    level_name: str,
    deriv_id: str,
    formula_ids: set[str],
    errors: list[str],
    warnings: list[str],
) -> None:
    """校验 L2 / L3 推导步骤列表结构、编号连续性与公式引用。"""
    if not isinstance(steps, list) or len(steps) == 0:
        errors.append(f"[{deriv_id}] {level_name} 必须为非空数组")
        return

    has_pitfall = False
    for idx, st in enumerate(steps, start=1):
        if not isinstance(st, dict):
            errors.append(f"[{deriv_id}] {level_name}[{idx}] 必须为对象")
            continue
        if st.get("step") != idx:
            errors.append(f"[{deriv_id}] {level_name}[{idx}] step 编号应为 {idx}，实际为 {st.get('step')}")
        if not isinstance(st.get("latex"), str) or not st["latex"].strip():
            errors.append(f"[{deriv_id}] {level_name}[{idx}] 缺少非空 latex")
        if not isinstance(st.get("note"), str) or not st["note"].strip():
            errors.append(f"[{deriv_id}] {level_name}[{idx}] 缺少非空 note")

        cited = st.get("cited_formula_ids", [])
        if not isinstance(cited, list):
            errors.append(f"[{deriv_id}] {level_name}[{idx}] cited_formula_ids 必须为数组")
        else:
            for cid in cited:
                if cid not in formula_ids:
                    errors.append(f"[{deriv_id}] {level_name}[{idx}] 悬空引用 cited_formula_ids: {cid}")

        if isinstance(st.get("pitfall"), str) and st["pitfall"].strip():
            has_pitfall = True

    if level_name == "L3_detailed" and not has_pitfall:
        warnings.append(f"[{deriv_id}] L3_detailed 建议至少包含 1 条 pitfall 易错提醒")


def validate_pack(
    pack_path: Path,
    schema_obj: dict[str, Any] | None,
    jsonschema_validator: Any | None,
) -> tuple[list[str], list[str], dict[str, Any]]:
    """校验单个 JSON 数据包，返回 (errors, warnings, summary)。"""
    errors: list[str] = []
    warnings: list[str] = []

    try:
        data = json.loads(pack_path.read_text(encoding="utf-8"))
    except Exception as exc:
        return [f"JSON 解析失败: {exc}"], warnings, {}

    # 1. 若安装了 jsonschema，执行官方 Draft 2020-12 校验
    if jsonschema_validator is not None and schema_obj is not None:
        for err in jsonschema_validator.iter_errors(data):
            loc = ".".join(str(p) for p in err.absolute_path) or "<root>"
            errors.append(f"[Schema:{loc}] {err.message}")

    # 2. 内置零依赖结构与枚举校验
    required_top = {"schema_version", "metadata", "formulas", "derivations"}
    missing_top = required_top - set(data.keys())
    extra_top = set(data.keys()) - required_top
    if missing_top:
        errors.append(f"缺少顶层必填字段: {sorted(missing_top)}")
    if extra_top:
        errors.append(f"存在未允许的顶层字段: {sorted(extra_top)}")

    if not isinstance(data.get("schema_version"), str) or not RE_SEMVER.match(data["schema_version"]):
        errors.append(f"schema_version 格式无效: {data.get('schema_version')}")

    meta = data.get("metadata", {})
    if not isinstance(meta, dict):
        errors.append("metadata 必须为对象")
    else:
        for k in ("pack_id", "title", "updated_at"):
            if not isinstance(meta.get(k), str) or not meta[k].strip():
                errors.append(f"metadata 缺少非空字段: {k}")
        if isinstance(meta.get("updated_at"), str) and not RE_DATE.match(meta["updated_at"]):
            errors.append(f"metadata.updated_at 日期格式应为 YYYY-MM-DD: {meta.get('updated_at')}")

    formulas = data.get("formulas", [])
    derivations = data.get("derivations", [])
    if not isinstance(formulas, list) or len(formulas) == 0:
        errors.append("formulas 必须为非空数组")
        return errors, warnings, {}
    if not isinstance(derivations, list):
        errors.append("derivations 必须为数组")
        return errors, warnings, {}

    # 3. 广义知识对象节点校验
    formula_ids: set[str] = set()
    req_f_keys = {"id", "name", "latex", "taxonomy", "variables", "conditions", "review"}
    allowed_f_keys = req_f_keys | {"node_kind", "aliases", "statement", "intuition", "worked_example", "applications"}

    for idx, f in enumerate(formulas):
        if not isinstance(f, dict):
            errors.append(f"formulas[{idx}] 必须为对象")
            continue
        fid = f.get("id", f"<formulas[{idx}]>")
        missing_f = req_f_keys - set(f.keys())
        extra_f = set(f.keys()) - allowed_f_keys
        if missing_f:
            errors.append(f"[{fid}] 缺少节点必填字段: {sorted(missing_f)}")
        if extra_f:
            errors.append(f"[{fid}] 存在未定义节点字段: {sorted(extra_f)}")
        if "node_kind" in f and f["node_kind"] not in VALID_NODE_KINDS:
            errors.append(f"[{fid}] node_kind 非法: {f['node_kind']}")
        if not isinstance(fid, str) or not RE_FORMULA_ID.match(fid):
            errors.append(f"[{fid}] 节点 ID 不符合 <discipline>.<subdomain>.<slug> 规范")
        elif fid in formula_ids:
            errors.append(f"[{fid}] 节点 ID 重复")
        else:
            formula_ids.add(fid)

        tax = f.get("taxonomy", {})
        if isinstance(tax, dict):
            discs = tax.get("disciplines", [])
            stages = tax.get("education_stages", [])
            topics = tax.get("topics", [])
            if not discs or not set(discs).issubset(VALID_DISCIPLINES):
                errors.append(f"[{fid}] taxonomy.disciplines 非法: {discs}")
            if not stages or not set(stages).issubset(VALID_STAGES):
                errors.append(f"[{fid}] taxonomy.education_stages 非法: {stages}")
            if not isinstance(topics, list) or not topics:
                errors.append(f"[{fid}] taxonomy.topics 必须为非空数组")

        for v_idx, var in enumerate(f.get("variables", [])):
            if not isinstance(var, dict):
                errors.append(f"[{fid}] variables[{v_idx}] 必须为对象")
                continue
            for vk in ("symbol", "name", "math_type", "domain"):
                if not isinstance(var.get(vk), str) or not var[vk].strip():
                    errors.append(f"[{fid}] variables[{v_idx}] 缺少字段: {vk}")
            if var.get("math_type") not in VALID_MATH_TYPES:
                errors.append(f"[{fid}] variables[{v_idx}] math_type 非法: {var.get('math_type')}")

        rev = f.get("review", {})
        if not isinstance(rev, dict) or rev.get("status") not in VALID_REVIEW_STATUS:
            errors.append(f"[{fid}] review.status 非法: {rev.get('status') if isinstance(rev, dict) else rev}")

    # 4. 推导边校验 + 邻接图构建
    deriv_ids: set[str] = set()
    in_deg: dict[str, int] = {fid: 0 for fid in formula_ids}
    out_deg: dict[str, int] = {fid: 0 for fid in formula_ids}
    undirected_adj: dict[str, set[str]] = defaultdict(set)

    req_d_keys = {
        "id",
        "from_formula_ids",
        "to_formula_id",
        "relation_type",
        "dependency_site",
        "bidirectional",
        "levels",
    }
    allowed_d_keys = req_d_keys | {"inference_rules"}

    for idx, d in enumerate(derivations):
        if not isinstance(d, dict):
            errors.append(f"derivations[{idx}] 必须为对象")
            continue
        did = d.get("id", f"<derivations[{idx}]>")
        missing_d = req_d_keys - set(d.keys())
        extra_d = set(d.keys()) - allowed_d_keys
        if missing_d:
            errors.append(f"[{did}] 缺少推导必填字段: {sorted(missing_d)}")
        if extra_d:
            errors.append(f"[{did}] 存在未定义推导字段: {sorted(extra_d)}")
        if not isinstance(did, str) or not RE_DERIV_ID.match(did):
            errors.append(f"[{did}] 推导 ID 不符合 deriv.<subdomain>.<slug> 规范")
        elif did in deriv_ids:
            errors.append(f"[{did}] 推导 ID 重复")
        else:
            deriv_ids.add(did)

        if d.get("relation_type") not in VALID_RELATION_TYPES:
            errors.append(f"[{did}] relation_type 非法: {d.get('relation_type')}")
        if d.get("dependency_site") not in VALID_DEP_SITES:
            errors.append(f"[{did}] dependency_site 非法: {d.get('dependency_site')}")
        if not isinstance(d.get("bidirectional"), bool):
            errors.append(f"[{did}] bidirectional 必须为布尔值")

        from_ids = d.get("from_formula_ids", [])
        to_id = d.get("to_formula_id")
        if not isinstance(from_ids, list) or len(from_ids) == 0:
            errors.append(f"[{did}] from_formula_ids 必须为非空数组")
        else:
            if to_id not in formula_ids:
                errors.append(f"[{did}] 悬空引用 to_formula_id: {to_id}")
            for fid in from_ids:
                if fid not in formula_ids:
                    errors.append(f"[{did}] 悬空引用 from_formula_id: {fid}")
                elif fid == to_id:
                    errors.append(f"[{did}] 检测到自环推导: {fid} -> {to_id}")
                elif to_id in formula_ids:
                    out_deg[fid] += 1
                    in_deg[to_id] += 1
                    undirected_adj[fid].add(to_id)
                    undirected_adj[to_id].add(fid)

        levels = d.get("levels", {})
        if not isinstance(levels, dict):
            errors.append(f"[{did}] levels 必须为对象")
        else:
            if not isinstance(levels.get("L1_summary"), str) or not levels["L1_summary"].strip():
                errors.append(f"[{did}] levels.L1_summary 必须为非空字符串")
            validate_steps(levels.get("L2_standard"), "L2_standard", did, formula_ids, errors, warnings)
            validate_steps(levels.get("L3_detailed"), "L3_detailed", did, formula_ids, errors, warnings)

    # 5. 孤立节点与连通分量检测
    isolated = sorted(fid for fid in formula_ids if in_deg[fid] == 0 and out_deg[fid] == 0)
    if isolated:
        warnings.append(f"存在 {len(isolated)} 个孤立节点（无任何入边或出边）: {isolated}")

    visited: set[str] = set()
    components = 0
    for fid in formula_ids:
        if fid in visited:
            continue
        components += 1
        queue = deque([fid])
        visited.add(fid)
        while queue:
            cur = queue.popleft()
            for nxt in undirected_adj[cur]:
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)

    summary = {
        "pack_id": meta.get("pack_id", pack_path.stem),
        "formula_count": len(formulas),
        "derivation_count": len(derivations),
        "multi_premise_count": sum(1 for d in derivations if len(d.get("from_formula_ids", [])) > 1),
        "isolated_count": len(isolated),
        "connected_components": components,
        "formula_ids": formula_ids,
        "derivation_ids": deriv_ids,
    }
    return errors, warnings, summary


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    data_dir = repo_root / "data"
    schema_path = repo_root / "schema" / "formula-graph.v1.schema.json"

    schema_obj = None
    jsonschema_validator = None
    if schema_path.exists():
        schema_obj = json.loads(schema_path.read_text(encoding="utf-8"))
        try:
            import jsonschema  # type: ignore

            jsonschema_validator = jsonschema.Draft202012Validator(schema_obj)
            schema_mode = "内置校验 + jsonschema (Draft 2020-12)"
        except ImportError:
            schema_mode = "内置零依赖校验（未安装 jsonschema）"
    else:
        schema_mode = "内置零依赖校验（未找到 schema 文件）"

    pack_files = sorted(p for p in data_dir.rglob("*.json") if p.name != "constants.json")
    if not pack_files:
        print("未在 data/ 目录下找到任何 JSON 数据包。")
        return 1

    print(f"=== Formula Graph 数据包校验开始（模式：{schema_mode}）===\n")

    total_errors = 0
    total_warnings = 0
    total_formulas = 0
    total_derivations = 0
    global_formula_owners: dict[str, list[str]] = defaultdict(list)
    global_deriv_owners: dict[str, list[str]] = defaultdict(list)

    for pf in pack_files:
        rel = pf.relative_to(repo_root)
        errs, warns, summary = validate_pack(pf, schema_obj, jsonschema_validator)
        status = "PASS" if not errs else "FAIL"
        print(
            f"[{status}] {rel} | "
            f"公式 {summary.get('formula_count', 0)} 个 · "
            f"推导 {summary.get('derivation_count', 0)} 条（多前提 {summary.get('multi_premise_count', 0)}）· "
            f"连通分量 {summary.get('connected_components', 0)} · "
            f"孤立节点 {summary.get('isolated_count', 0)}"
        )
        for e in errs:
            print(f"  [ERROR] {e}")
        for w in warns:
            print(f"  [WARN]  {w}")

        total_errors += len(errs)
        total_warnings += len(warns)
        total_formulas += summary.get("formula_count", 0)
        total_derivations += summary.get("derivation_count", 0)
        for fid in summary.get("formula_ids", set()):
            global_formula_owners[fid].append(str(rel))
        for did in summary.get("derivation_ids", set()):
            global_deriv_owners[did].append(str(rel))

    # 跨数据包全局 ID 冲突检测
    dup_formulas = {k: v for k, v in global_formula_owners.items() if len(v) > 1}
    dup_derivs = {k: v for k, v in global_deriv_owners.items() if len(v) > 1}
    if dup_formulas or dup_derivs:
        print("\n[跨包 ID 重叠提示]")
        for fid, owners in dup_formulas.items():
            print(f"  [WARN] 公式 ID 跨包复用: {fid} -> {owners}")
            total_warnings += 1
        for did, owners in dup_derivs.items():
            print(f"  [ERROR] 推导 ID 跨包冲突: {did} -> {owners}")
            total_errors += 1

    # 构建产物（site/ PWA、常数子库双向联动、对称/反例边一致性、体积预算、零 fetch 与语法检查、隐私路径泄漏）校验
    site_dir = repo_root / "site"
    if site_dir.exists():
        import shutil
        import subprocess
        import tempfile

        local_path_re = re.compile(r"(/Users/[^\s\"'<>]+|[A-Za-z]:\\Users\\[^\s\"'<>]+)")
        req_site_files = [
            "index.html",
            ".nojekyll",
            "manifest.webmanifest",
            "sw.js",
            "icon.svg",
            "icon-192.png",
            "icon-512.png",
            "assets/app.css",
            "assets/bg-light.webp",
            "assets/bg-dark.webp",
            "assets/brand-mark.png",
            "assets/analytics.js",
            "assets/search_loader.js",
            "data/index.js",
            "data/idx/meta.js",
            "data/constants.js",
        ] + [f"data/idx/b{i}.js" for i in range(16)]
        site_errors: list[str] = []
        for rel_f in req_site_files:
            if not (site_dir / rel_f).exists():
                site_errors.append(f"缺少构建产物文件: site/{rel_f}")

        manifest_path = site_dir / "manifest.webmanifest"
        if manifest_path.exists():
            try:
                mf = json.loads(manifest_path.read_text(encoding="utf-8"))
                for mk in ("name", "short_name", "start_url", "display", "icons"):
                    if mk not in mf:
                        site_errors.append(f"site/manifest.webmanifest 缺少字段: {mk}")
            except Exception as exc:
                site_errors.append(f"site/manifest.webmanifest 解析失败: {exc}")

        # P1: 物理常数与 SI 量纲子库双向联动校验（0 断链）+ 对称/反例边一致性校验
        constants_json_path = repo_root / "data" / "constants.json"
        master_bundle_path = repo_root / "bundles" / "master-graph-237.json"
        if not constants_json_path.exists():
            site_errors.append("缺少物理常数子库: data/constants.json")
        elif master_bundle_path.exists():
            def _norm_dim(d: str) -> str:
                return re.sub(r"\s+", " ", re.sub(r"\{([^}]+)\}", r"\1", str(d or ""))).strip()

            cdata = json.loads(constants_json_path.read_text(encoding="utf-8"))
            mg = json.loads(master_bundle_path.read_text(encoding="utf-8"))
            known_dims = set()
            known_units = set()
            known_qkinds = set()
            for b in cdata.get("si_base_dimensions", []):
                known_dims.add(_norm_dim(b.get("symbol", "")))
                known_units.add(b.get("si_unit", ""))
                known_qkinds.update(b.get("quantity_kinds", []))
            for dd in cdata.get("derived_dimensions", []):
                known_dims.add(_norm_dim(dd.get("dimension", "")))
                for al in dd.get("aliases", []):
                    known_dims.add(_norm_dim(al))
                known_units.update(dd.get("si_units", []))
                known_qkinds.update(dd.get("quantity_kinds", []))
            for c in cdata.get("constants", []):
                known_dims.add(_norm_dim(c.get("dimension", "")))
                known_units.add(c.get("si_unit", ""))
                known_qkinds.update(c.get("quantity_kinds", []))

            missing_dims = set()
            for f in mg.get("formulas", []):
                for v in f.get("variables", []):
                    dval = _norm_dim(v.get("dimension", ""))
                    if dval and dval not in known_dims:
                        missing_dims.add(dval)
            if missing_dims:
                site_errors.append(f"constants.json 缺少图谱变量量纲映射（断链）: {sorted(missing_dims)}")

            # 对称边与反例边一致性校验
            all_fids = {f["id"] for f in mg.get("formulas", [])}
            for d in mg.get("derivations", []):
                rt = d.get("relation_type")
                to_id = d.get("to_formula_id")
                from_ids = d.get("from_formula_ids", [])
                if rt == "counterexample_to" and to_id not in all_fids:
                    site_errors.append(f"counterexample_to 目标节点不存在: {d.get('id')} -> {to_id}")
                if rt in ("equivalent_to", "dual_of"):
                    if to_id not in all_fids or any(fid not in all_fids for fid in from_ids):
                        site_errors.append(f"对称关系边端点缺失: {d.get('id')}")
                    if to_id in from_ids:
                        site_errors.append(f"对称关系边存在自环: {d.get('id')}")

        shards_dir = site_dir / "data" / "shards"
        shard_files = sorted(shards_dir.glob("*.js")) if shards_dir.exists() else []
        if not shard_files:
            site_errors.append("缺少分片目录或分片文件: site/data/shards/*.js")

        privacy_targets = [
            site_dir / f for f in (
                "index.html", "assets/app.css", "assets/analytics.js", "assets/search_loader.js",
                "manifest.webmanifest", "sw.js", "data/index.js", "data/idx/meta.js", "data/constants.js"
            )
        ] + shard_files + [site_dir / "data" / "idx" / f"b{i}.js" for i in range(16)]
        privacy_leaks = 0
        for p in privacy_targets:
            if p.exists():
                hits = local_path_re.findall(p.read_text(encoding="utf-8"))
                if hits:
                    privacy_leaks += len(hits)
                    site_errors.append(f"隐私红线违规: {p.relative_to(repo_root)} 含本机路径 {hits[:2]}")

        index_js = site_dir / "data" / "index.js"
        constants_js = site_dir / "data" / "constants.js"
        app_css = site_dir / "assets" / "app.css"
        analytics_js = site_dir / "assets" / "analytics.js"
        search_loader_js = site_dir / "assets" / "search_loader.js"
        index_html = site_dir / "index.html"
        index_js_kb = round(index_js.stat().st_size / 1024, 1) if index_js.exists() else 0.0
        constants_js_kb = round(constants_js.stat().st_size / 1024, 1) if constants_js.exists() else 0.0
        app_css_kb = round(app_css.stat().st_size / 1024, 1) if app_css.exists() else 0.0
        analytics_js_kb = round(analytics_js.stat().st_size / 1024, 1) if analytics_js.exists() else 0.0
        search_loader_kb = round(search_loader_js.stat().st_size / 1024, 1) if search_loader_js.exists() else 0.0
        index_html_kb = round(index_html.stat().st_size / 1024, 1) if index_html.exists() else 0.0
        max_shard_kb = round(max((sf.stat().st_size / 1024 for sf in shard_files), default=0.0), 1)
        graph_js_kb = index_js_kb

        # P2 体积预算检查（单分片 <= 500 KB）
        if index_html_kb > 300.0:
            site_errors.append(f"体积超预算: site/index.html ({index_html_kb} KB > 300 KB)")
        if app_css_kb > 80.0:
            site_errors.append(f"体积超预算: site/assets/app.css ({app_css_kb} KB > 80 KB)")
        if analytics_js_kb > 120.0:
            site_errors.append(f"体积超预算: site/assets/analytics.js ({analytics_js_kb} KB > 120 KB)")
        if search_loader_kb > 50.0:
            site_errors.append(f"体积超预算: site/assets/search_loader.js ({search_loader_kb} KB > 50 KB)")
        if index_js_kb > 250.0:
            site_errors.append(f"体积超预算: site/data/index.js ({index_js_kb} KB > 250 KB)")
        if constants_js_kb > 80.0:
            site_errors.append(f"体积超预算: site/data/constants.js ({constants_js_kb} KB > 80 KB)")
        for sf in shard_files:
            sf_kb = round(sf.stat().st_size / 1024, 1)
            if sf_kb > 500.0:
                site_errors.append(f"分片体积超预算: site/data/shards/{sf.name} ({sf_kb} KB > 500 KB)")

        # 离线红线：site/index.html、analytics.js 与 search_loader.js 零 fetch(
        html_text = index_html.read_text(encoding="utf-8") if index_html.exists() else ""
        if re.search(r"\bfetch\s*\(", html_text):
            site_errors.append("离线红线违规: site/index.html 存在 fetch() 调用")
        if analytics_js.exists() and re.search(r"\bfetch\s*\(", analytics_js.read_text(encoding="utf-8")):
            site_errors.append("离线红线违规: site/assets/analytics.js 存在 fetch() 调用")
        if search_loader_js.exists() and re.search(r"\bfetch\s*\(", search_loader_js.read_text(encoding="utf-8")):
            site_errors.append("离线红线违规: site/assets/search_loader.js 存在 fetch() 调用")

        # Node 语法检查（覆盖 index.js、分片、16 桶 VLQ、constants.js、analytics.js、search_loader.js、sw.js 与内联脚本）
        node_bin = shutil.which("node")
        if node_bin:
            js_to_check = [
                site_dir / r for r in ("data/index.js", "data/idx/meta.js", "data/constants.js", "assets/analytics.js", "assets/search_loader.js", "sw.js")
            ] + shard_files + [site_dir / "data" / "idx" / f"b{i}.js" for i in range(16)]
            for js_path in js_to_check:
                if js_path.exists():
                    proc = subprocess.run([node_bin, "--check", str(js_path)], capture_output=True, text=True)
                    if proc.returncode != 0:
                        site_errors.append(f"JS 语法校验失败 {js_path.relative_to(repo_root)}: {proc.stderr.strip()[:200]}")
            inline_scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", html_text, flags=re.IGNORECASE)
            for idx_s, code in enumerate(inline_scripts, 1):
                if not code.strip():
                    continue
                with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
                    tf.write(code)
                    tmp_path = Path(tf.name)
                try:
                    proc = subprocess.run([node_bin, "--check", str(tmp_path)], capture_output=True, text=True)
                    if proc.returncode != 0:
                        site_errors.append(f"内联脚本 #{idx_s} 语法校验失败: {proc.stderr.strip()[:200]}")
                finally:
                    tmp_path.unlink(missing_ok=True)

        # UI 去 AI 味与视觉规范静态门禁 (ui_anti_slop)
        anti_slop_errors: list[str] = []
        css_text = app_css.read_text(encoding="utf-8") if app_css.exists() else ""
        for req_tok in ("body::before", "bg-light.webp", "bg-dark.webp", "@media print", "--fs-", "nth-child(even)"):
            if req_tok not in css_text:
                anti_slop_errors.append(f"ui_anti_slop: site/assets/app.css 缺少规范项 {req_tok}")
        css_no_root = re.sub(r":root(?:\[[^\]]+\])?\s*\{[^}]*\}", "", css_text, flags=re.S)
        raw_px_fs = re.findall(r"font-size\s*:\s*[0-9.]+px", css_no_root)
        if raw_px_fs:
            anti_slop_errors.append(f"ui_anti_slop: app.css 在 :root 外仍有 {len(raw_px_fs)} 处原始 px 字号")
        thick_bl = re.findall(r"border-left[^;\n]*(?:[3-9]|\d{2,})px", css_text)
        if thick_bl:
            anti_slop_errors.append(f"ui_anti_slop: app.css 存在 {len(thick_bl)} 处 >=3px 左侧粗色条")
        if "animate-pulse" in css_text or "animate-pulse" in html_text:
            anti_slop_errors.append("ui_anti_slop: 检测到禁用动画 animate-pulse")
        static_html = re.sub(r"<script\b[^>]*>.*?</script>", "", html_text, flags=re.S | re.I)
        static_html = re.sub(r"<style\b[^>]*>.*?</style>", "", static_html, flags=re.S | re.I)
        static_emojis = re.findall(r"[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F]", static_html)
        if static_emojis:
            anti_slop_errors.append(f"ui_anti_slop: 静态 HTML 残留 {len(static_emojis)} 处装饰性 emoji")
        banned_cdns = re.findall(r"https?://(?:fonts\.googleapis\.com|fonts\.gstatic\.com|unpkg\.com|cdnjs\.cloudflare\.com|cdn\.tailwindcss\.com)[^\"'\s>]+", html_text)
        if banned_cdns:
            anti_slop_errors.append(f"ui_anti_slop: 检测到禁用外链 CDN {banned_cdns[:2]}")
        if "brand-mark.png" not in html_text:
            anti_slop_errors.append("ui_anti_slop: index.html 未引用 brand-mark.png")
        ui_anti_slop_status = "PASS" if not anti_slop_errors else "FAIL"
        site_errors.extend(anti_slop_errors)

        site_status = "PASS" if not site_errors else "FAIL"
        print(
            f"\n[{site_status}] site/ 产物、常数联动与门禁校验 | ui_anti_slop: {ui_anti_slop_status} | "
            f"index.html {index_html_kb} KB · app.css {app_css_kb} KB · analytics.js {analytics_js_kb} KB · "
            f"index.js {index_js_kb} KB · {len(shard_files)}分片(max {max_shard_kb} KB) · 16桶VLQ · constants.js {constants_js_kb} KB · 隐私泄漏 {privacy_leaks}"
        )
        for se in site_errors:
            print(f"  [ERROR] {se}")
        total_errors += len(site_errors)

    print(
        f"\n=== 校验汇总：{len(pack_files)} 个数据包 | "
        f"累计 {total_formulas} 公式 / {total_derivations} 推导 | "
        f"{total_errors} 错误 / {total_warnings} 警告 ==="
    )
    return 0 if total_errors == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
