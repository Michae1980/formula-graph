/**
 * formula-graph P2 骨架索引分片懒加载器 & 16 桶 Base64-VLQ 压缩倒排检索引擎
 * 零外部依赖、零网络请求 API（通过动态 script 标签注入实现 file:// 双击零 CORS 离线按需加载）
 */
(function (global) {
  "use strict";

  const VLQ_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const VLQ_MAP = {};
  for (let i = 0; i < VLQ_ALPHABET.length; i++) VLQ_MAP[VLQ_ALPHABET[i]] = i;

  const loadedShards = new Set();
  const pendingShards = {};
  const loadedBuckets = {};
  const pendingBuckets = {};
  let boundFormulaById = {};
  let boundDerivById = {};
  let boundDocIndex = [];
  let boundShardManifest = [];
  let onShardMergedCb = null;

  function fnv1a32(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) {
        h ^= code;
        h = Math.imul(h, 0x01000193) >>> 0;
      } else if (code < 0x800) {
        h ^= (0xc0 | (code >> 6));
        h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (0x80 | (code & 0x3f));
        h = Math.imul(h, 0x01000193) >>> 0;
      } else {
        h ^= (0xe0 | (code >> 12));
        h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (0x80 | ((code >> 6) & 0x3f));
        h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (0x80 | (code & 0x3f));
        h = Math.imul(h, 0x01000193) >>> 0;
      }
    }
    return h >>> 0;
  }

  function bucketOfToken(token) {
    return fnv1a32(token) % 16;
  }

  function decodeVlqDelta(encoded) {
    if (!encoded) return [];
    const out = [];
    let prev = 0;
    let val = 0;
    let shift = 0;
    for (let i = 0; i < encoded.length; i++) {
      const digit = VLQ_MAP[encoded[i]];
      if (digit === undefined) continue;
      const cont = digit & 32;
      val |= (digit & 31) << shift;
      if (cont) {
        shift += 5;
      } else {
        prev += val;
        out.push(prev);
        val = 0;
        shift = 0;
      }
    }
    return out;
  }

  function tokenizeQuery(text) {
    const s = String(text || "").toLowerCase().trim();
    if (!s) return [];
    const tokens = new Set();
    const asciiMatches = s.match(/[a-z0-9_]{2,}/g) || [];
    asciiMatches.forEach(t => tokens.add(t));
    const cjkRuns = s.match(/[\u4e00-\u9fff]+/g) || [];
    cjkRuns.forEach(run => {
      if (run.length === 1) {
        tokens.add(run);
      } else {
        for (let i = 0; i < run.length - 1; i++) {
          tokens.add(run.slice(i, i + 2));
        }
      }
    });
    return Array.from(tokens);
  }

  function injectScript(src, onError) {
    if (typeof document === "undefined" || !document.head) return false;
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    if (onError) s.onerror = onError;
    document.head.appendChild(s);
    return true;
  }

  function mergeShardPayload(shardId, data) {
    if (!data || typeof data !== "object") return;
    const fMap = data.formulas || {};
    Object.keys(fMap).forEach(fid => {
      const target = boundFormulaById[fid];
      if (!target) return;
      const patch = fMap[fid];
      if (patch.statement !== undefined) target.statement = patch.statement;
      if (Array.isArray(patch.conditions)) target.conditions = patch.conditions;
      if (patch.review && typeof patch.review === "object") target.review = patch.review;
      if (Array.isArray(patch.variables)) target.variables = patch.variables;
      if (patch.intuition !== undefined) target.intuition = patch.intuition;
      if (patch.worked_example !== undefined) target.worked_example = patch.worked_example;
      if (Array.isArray(patch.applications)) target.applications = patch.applications;
      target._shardLoaded = true;
    });
    const dMap = data.derivations || {};
    Object.keys(dMap).forEach(did => {
      const target = boundDerivById[did];
      if (!target) return;
      const patch = dMap[did];
      if (patch.levels) target.levels = patch.levels;
      if (Array.isArray(patch.inference_rules)) target.inference_rules = patch.inference_rules;
      target._shardLoaded = true;
    });
    loadedShards.add(shardId);
    if (typeof onShardMergedCb === "function") onShardMergedCb(shardId);
  }

  global.__FG_REGISTER_SHARD = function (shardId, data) {
    mergeShardPayload(shardId, data);
    const cbs = pendingShards[shardId] || [];
    delete pendingShards[shardId];
    cbs.forEach(fn => { try { fn(shardId); } catch (_) {} });
  };

  global.__FG_REGISTER_IDX_BUCKET = function (bucketId, postings) {
    loadedBuckets[bucketId] = postings || {};
    const cbs = pendingBuckets[bucketId] || [];
    delete pendingBuckets[bucketId];
    cbs.forEach(fn => { try { fn(bucketId); } catch (_) {} });
  };

  function bindGraph(opts) {
    boundFormulaById = opts.formulaById || {};
    boundDerivById = opts.derivById || {};
    boundDocIndex = opts.docIndex || [];
    boundShardManifest = opts.shardManifest || [];
    onShardMergedCb = opts.onShardMerged || null;
  }

  function ensureShardLoaded(shardId, cb) {
    if (!shardId || loadedShards.has(shardId)) {
      if (cb) cb(shardId);
      return;
    }
    if (!pendingShards[shardId]) {
      pendingShards[shardId] = [];
      if (cb) pendingShards[shardId].push(cb);
      injectScript(`./data/shards/${shardId}.js`, () => {
        const cbs = pendingShards[shardId] || [];
        delete pendingShards[shardId];
        cbs.forEach(fn => { try { fn(null); } catch (_) {} });
      });
    } else if (cb) {
      pendingShards[shardId].push(cb);
    }
  }

  function ensureAllShardsLoaded(cb) {
    const missing = boundShardManifest.filter(s => s && s.id && !loadedShards.has(s.id)).map(s => s.id);
    if (!missing.length) {
      if (cb) cb();
      return;
    }
    let remaining = missing.length;
    missing.forEach(sid => {
      ensureShardLoaded(sid, () => {
        remaining -= 1;
        if (remaining <= 0 && cb) cb();
      });
    });
  }

  function ensureBucketLoaded(bucketId, cb) {
    if (loadedBuckets[bucketId]) {
      if (cb) cb(bucketId);
      return;
    }
    if (!pendingBuckets[bucketId]) {
      pendingBuckets[bucketId] = [];
      if (cb) pendingBuckets[bucketId].push(cb);
      injectScript(`./data/idx/b${bucketId}.js`, () => {
        loadedBuckets[bucketId] = {};
        const cbs = pendingBuckets[bucketId] || [];
        delete pendingBuckets[bucketId];
        cbs.forEach(fn => { try { fn(bucketId); } catch (_) {} });
      });
    } else if (cb) {
      pendingBuckets[bucketId].push(cb);
    }
  }

  function searchLoadedBucketsSync(query) {
    const tokens = tokenizeQuery(query);
    if (!tokens.length) return { scores: {}, missingBuckets: [] };
    const missingBuckets = [];
    const scores = {};
    tokens.forEach(tok => {
      const b = bucketOfToken(tok);
      const postings = loadedBuckets[b];
      if (!postings) {
        if (!missingBuckets.includes(b)) missingBuckets.push(b);
        return;
      }
      const enc = postings[tok];
      if (!enc) return;
      const docIds = decodeVlqDelta(enc);
      docIds.forEach(docIdx => {
        const fid = boundDocIndex[docIdx];
        if (fid) scores[fid] = (scores[fid] || 0) + 1;
      });
    });
    return { scores, missingBuckets };
  }

  function queryVlqBuckets(query, cb) {
    const res = searchLoadedBucketsSync(query);
    if (!res.missingBuckets.length) {
      if (cb) cb(res.scores);
      return res.scores;
    }
    let rem = res.missingBuckets.length;
    res.missingBuckets.forEach(b => {
      ensureBucketLoaded(b, () => {
        rem -= 1;
        if (rem <= 0) {
          const finalRes = searchLoadedBucketsSync(query);
          if (cb) cb(finalRes.scores);
        }
      });
    });
    return res.scores;
  }

  global.FormulaSearchLoader = {
    fnv1a32,
    bucketOfToken,
    decodeVlqDelta,
    tokenizeQuery,
    bindGraph,
    ensureShardLoaded,
    ensureAllShardsLoaded,
    ensureBucketLoaded,
    searchLoadedBucketsSync,
    queryVlqBuckets,
    getStats() {
      return {
        loadedShards: Array.from(loadedShards),
        loadedBucketsCount: Object.keys(loadedBuckets).length,
        totalShards: boundShardManifest.length
      };
    }
  };
})(window);
