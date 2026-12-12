/* po0 firewall · standalone Surge script
 * Upstream: https://github.com/w0ven/po0fw · original author reallinzc
 * Maintained for ClaraCora/ege. No runtime imports or external library dependencies.
 */
var FWCore = (function () {
  var VERSION = 2;
  var PREFIX = "po0_fw_v2_";
  var API_BASE = "https://124.221.69.228/api/firewall/";
  var HISTORY_MS = 24 * 3600000;
  var SUCCESS_MS = 10 * 60000;
  var FAILURE_MS = 15000;
  var ALERT_MS = 30 * 60000;
  var inFlight = Object.create(null);

  // SHA-256, UTF-8 input. No Node/WebCrypto dependency in mobile script runtimes.
  function fingerprint(value) {
    var safe = String(value).replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, function (part) { return part.length === 2 ? part : "\uFFFD"; });
    var input = unescape(encodeURIComponent(safe));
    var words = [], length = input.length, i, j;
    var h = [1779033703,3144134277,1013904242,2773480762,1359893119,2600822924,528734635,1541459225];
    var k = [1116352408,1899447441,3049323471,3921009573,961987163,1508970993,2453635748,2870763221,3624381080,310598401,607225278,1426881987,1925078388,2162078206,2614888103,3248222580,3835390401,4022224774,264347078,604807628,770255983,1249150122,1555081692,1996064986,2554220882,2821834349,2952996808,3210313671,3336571891,3584528711,113926993,338241895,666307205,773529912,1294757372,1396182291,1695183700,1986661051,2177026350,2456956037,2730485921,2820302411,3259730800,3345764771,3516065817,3600352804,4094571909,275423344,430227734,506948616,659060556,883997877,958139571,1322822218,1537002063,1747873779,1955562222,2024104815,2227730452,2361852424,2428436474,2756734187,3204031479,3329325298];
    function rr(x, n) { return (x >>> n) | (x << (32 - n)); }
    for (i = 0; i < length; i++) words[i >> 2] = (words[i >> 2] || 0) | input.charCodeAt(i) << (24 - (i % 4) * 8);
    words[length >> 2] = (words[length >> 2] || 0) | 128 << (24 - (length % 4) * 8);
    var blocks = Math.ceil((length + 9) / 64) * 16;
    words[blocks - 1] = length * 8;
    for (i = 0; i < blocks; i += 16) {
      var w = [], a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], q = h[7];
      for (j = 0; j < 64; j++) {
        if (j < 16) w[j] = words[i + j] | 0;
        else {
          var x = w[j - 15], y = w[j - 2];
          w[j] = (w[j - 16] + (rr(x,7) ^ rr(x,18) ^ x >>> 3) + w[j - 7] + (rr(y,17) ^ rr(y,19) ^ y >>> 10)) | 0;
        }
        var t1 = (q + (rr(e,6) ^ rr(e,11) ^ rr(e,25)) + ((e & f) ^ (~e & g)) + k[j] + w[j]) | 0;
        var t2 = ((rr(a,2) ^ rr(a,13) ^ rr(a,22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        q = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      [a,b,c,d,e,f,g,q].forEach(function (n, index) { h[index] = (h[index] + n) | 0; });
    }
    return h.map(function (n) { return ("00000000" + (n >>> 0).toString(16)).slice(-8); }).join("");
  }

  function redact(value, items) {
    var text = String(value === null || value === undefined ? "" : value);
    // A shorter token can be a prefix of a longer one. Mask the whole value first.
    text = text.replace(/pgnfw_[^\s/"'<>?,;&\\]+/gi, "[Token]");
    (items || []).forEach(function (item) {
      if (item.token) {
        text = text.split(item.token).join("[Token]");
        try { text = text.split(encodeURIComponent(item.token)).join("[Token]"); } catch (e) {}
      }
    });
    return text;
  }
  function message(value, items) { return redact(value, items).replace(/\s+/g, " ").trim().slice(0, 180); }
  function slotPresent(value) { return value !== null && value !== undefined && value !== ""; }
  function error(kind, text, status) {
    return {applied: false, kind: kind, error: message(text), status: status || null,
      conflict: kind === "conflict", recovery: recovery(kind)};
  }
  function recovery(kind) {
    if (kind === "config") return "请在模块设置中修改参数";
    if (kind === "auth") return "请检查模块中的 Token 和访问权限";
    if (kind === "conflict") return "请在控制台核对并移除本机旧槽位";
    if (kind === "request") return "请核对 Token 和槽位设置";
    if (kind === "network") return "请检查网络连接后刷新";
    if (kind === "rate") return "请等下次自动上报";
    return "请稍后刷新";
  }
  function parse(raw) {
    var parts = String(raw || "").trim().split(/[,|;、，；\s]+/).filter(Boolean);
    var items = [], seen = Object.create(null);
    parts.forEach(function (part) {
      part = part.replace(/^["']+|["']+$/g, "");
      var pair = part.split("@"), token = pair[0], slot = null, issue = null;
      if (!/^pgnfw_[A-Za-z0-9._~+=%\-]+$/.test(token)) issue = "Token 格式不正确，需以 pgnfw_ 开头";
      if (pair.length > 2 || (pair.length === 2 && !/^\d+$/.test(pair[1]))) issue = "槽位必须是非负整数，例如 @0";
      if (!issue && pair.length === 2) {
        slot = Number(pair[1]);
        if (!isFinite(slot) || slot > 9007199254740991) issue = "槽位数值过大";
      }
      var identity = fingerprint(token || part);
      if (!issue && seen[identity]) {
        if (seen[identity].slot === slot) return;
        issue = "同一 Token 配置了不同槽位，请仅保留一项";
        seen[identity].error = error("config", issue);
      }
      var item = {token: token, slot: slot, identity: identity, index: items.length};
      if (issue) item.error = error("config", issue);
      else seen[identity] = item;
      items.push(item);
    });
    return {items: items, identity: fingerprint(JSON.stringify(items.map(function (item) {
      return [item.identity, item.slot, item.error ? item.error.error : ""];
    })))};
  }

  function ipParts(value) {
    if (typeof value !== "string") return null;
    value = value.trim();
    var pair = value.split("/"), parts = pair[0].split(".");
    if (pair.length > 2) return null;
    if (parts.length === 4 && parts.every(function (part) { return /^\d{1,3}$/.test(part) && Number(part) <= 255; })) {
      if (pair.length === 2 && (!/^\d+$/.test(pair[1]) || Number(pair[1]) > 32)) return null;
      return {value:value, words:parts.map(Number), bits:8, prefix:pair.length === 2 ? Number(pair[1]) : null};
    }
    if (/^[0-9a-f:]+$/i.test(pair[0]) && pair[0].indexOf(":") !== -1) {
      var halves = pair[0].split("::");
      if (halves.length > 2) return null;
      var left = halves[0] ? halves[0].split(":") : [], right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
      var groups = left.concat(right);
      if (groups.some(function (part) { return !/^[0-9a-f]{1,4}$/i.test(part); }) ||
          (halves.length === 1 ? groups.length !== 8 : groups.length >= 8)) return null;
      if (pair.length === 2 && (!/^\d+$/.test(pair[1]) || Number(pair[1]) > 128)) return null;
      if (halves.length === 2) { while (left.length + right.length < 8) left.push("0"); groups = left.concat(right); }
      return {value:value, words:groups.map(function (part) { return parseInt(part,16); }), bits:16, prefix:pair.length === 2 ? Number(pair[1]) : null};
    }
    return null;
  }
  function address(value) { var parsed = ipParts(value); return parsed && parsed.value; }
  function contains(left, right) {
    if (!left || !right || left.bits !== right.bits) return false;
    // PO0 also returns a mix of bare IPs and /24s. Two explicit CIDRs are directional.
    if (left.prefix !== null && right.prefix !== null && left.prefix > right.prefix) return false;
    var prefix = left.prefix !== null ? left.prefix : right.prefix !== null ? right.prefix : left.bits * left.words.length;
    for (var i = 0; i < left.words.length && prefix > 0; i++) {
      var shift = Math.max(0,left.bits - prefix);
      if ((left.words[i] >>> shift) !== (right.words[i] >>> shift)) return false;
      prefix -= left.bits;
    }
    return true;
  }
  function sameC24(a, b) { return contains(ipParts(a),ipParts(b)); }
  function canonical(ip) {
    var clean = address(ip);
    return clean && clean.split(".").length === 4 && (clean.indexOf("/") < 0 || /\/24$/.test(clean)) ? clean.split(".").slice(0,3).join(".") + ".0/24" : clean;
  }
  function httpError(status, data, text) {
    var detail = data ? data.message || data.msg || data.error : text;
    detail = typeof detail === "string" ? detail.slice(0, 512) : "";
    var kind = "request", label = "请求被拒绝";
    if (status === 429) { kind = "rate"; label = "请求过于频繁"; }
    else if (status === 408) { kind = "timeout"; label = "请求超时"; }
    else if (status >= 500) { kind = "server"; label = "服务暂时不可用"; }
    else if ((status === 403 || status === 409) && /slot|槽位|坑位/i.test(detail) && /conflict|already|occupied|another|different|冲突|占用|已在|其他|其它/i.test(detail)) {
      kind = "conflict";
      label = "槽位冲突";
    } else if (status === 401 || status === 403 || /token|unauthori[sz]ed|凭证|认证/i.test(detail)) {
      kind = "auth";
      label = status === 403 ? "访问被拒绝" : "Token 验证失败";
    }
    // The service and the client may echo a URL containing the token. Only display known text.
    var failed = error(kind, label + " · HTTP " + status, status);
    var outlet = data && address(data.currentIp);
    if (outlet) failed.currentIp = outlet;
    return failed;
  }
  function validSlot(slot) {
    return slot === null || typeof slot === "number" && slot >= 0 && slot <= 9007199254740991 && slot % 1 === 0;
  }
  function membership(st, requestedSlot) {
    var outlet = ipParts(st.currentIp), localIp = null, best = -1;
    if (st.enabled && !outlet) return null;
    for (var i = 0; i < st.whitelist.length; i++) {
      var ip = st.whitelist[i], parsed = ipParts(ip), slot = st.slotOf[ip];
      if (!parsed || slot !== undefined && !validSlot(slot)) return null;
      if (!contains(parsed, outlet)) continue;
      // Prefer an exact slot over legacy entries without slot metadata, then an explicit mismatch.
      var rank = !slotPresent(requestedSlot) || slot === requestedSlot ? 2 : !slotPresent(slot) ? 1 : 0;
      if (rank > best) {
        localIp = ip;
        best = rank;
      }
    }
    var slotMismatch = best === 0;
    return {localIp:localIp, slotMismatch:slotMismatch, applied:st.enabled && !!localIp && !slotMismatch};
  }
  function normalize(status, text, requestedSlot) {
    var data;
    try { data = JSON.parse(text); } catch (e) {}
    if (!status) return error("network", "连接失败");
    if (status < 200 || status >= 300) return httpError(status, data, text);
    var code = data && data.code;
    if (typeof code === "string" && /^[45]\d\d$/.test(code)) code = Number(code);
    if (Number.isInteger(code) && code >= 400 && code < 600) return httpError(code, data, text);
    if (!data || typeof data.enabled !== "boolean" || !Array.isArray(data.whitelist)) return error("schema", "服务返回的名单格式异常");
    var st = {enabled:data.enabled, currentIp:address(data.currentIp), whitelist:[], slotOf:Object.create(null),
      limit:Number.isSafeInteger(data.limit) && data.limit >= 0 ? data.limit : null};
    var seen = Object.create(null);
    for (var i = 0; i < data.whitelist.length; i++) {
      var entry = data.whitelist[i], ip = typeof entry === "string" ? entry : entry && entry.ip;
      if (typeof ip !== "string") return error("schema", "白名单地址无效");
      ip = ip.trim();
      if (!seen[ip]) st.whitelist.push(ip);
      seen[ip] = true;
      if (slotPresent(entry.slot)) {
        if (!validSlot(entry.slot) || ip in st.slotOf && st.slotOf[ip] !== entry.slot) return error("schema", "白名单槽位异常");
        st.slotOf[ip] = entry.slot;
      }
    }
    var match = membership(st, requestedSlot);
    if (!match) return error("schema", "出口或白名单地址无效");
    return Object.assign(st, match);
  }
  function read(adapter, key) { try { return adapter.read(key); } catch (e) { return null; } }
  function write(adapter, key, value) { try { adapter.write(key, value); } catch (e) {} }
  function saveCache(adapter, key, state) {
    write(adapter,key,state);
    // Network addresses can change often. Bound retained payloads instead of accumulating one large record per network forever.
    var indexKey = PREFIX + "cache_index", prior = read(adapter,indexKey);
    if (Array.isArray(prior) && prior.length <= 8 && prior[prior.length - 1] === key) return;
    if (!Array.isArray(prior) && adapter.remove) {
      try { adapter.remove("po0_fw_widget_cache"); } catch (e) {}
    }
    var list = (Array.isArray(prior) ? prior : []).filter(function (entry) {
      return typeof entry === "string" && /^po0_fw_v2_cache_[0-9a-f]{64}_[0-9a-f]{64}$/.test(entry) && entry !== key;
    });
    list.push(key);
    while (list.length > 8) {
      var expired = list.shift();
      try { if (adapter.remove) adapter.remove(expired); else write(adapter,expired,null); } catch (e) {}
    }
    write(adapter,indexKey,list);
  }
  function history(adapter, identity) {
    var saved = read(adapter, PREFIX + "history_" + identity), now = Date.now(), cutoff = now - HISTORY_MS;
    return (Array.isArray(saved) ? saved : []).filter(function (entry) {
      return entry && address(entry.ip) && typeof entry.lastSeenAt === "number" && entry.lastSeenAt > cutoff && entry.lastSeenAt <= now;
    }).slice(-20);
  }
  function observe(adapter, item, st, cellular) {
    var list = history(adapter, item.identity), now = Date.now();
    // Only cellular observations affect the marker. Fixed-network refreshes just read its expiry.
    if (st.applied && cellular) {
      var key = canonical(st.currentIp);
      var index = list.findIndex(function (record) { return record.ip === key; });
      var entry = index < 0 ? {ip:key} : list.splice(index, 1)[0];
      entry.lastSeenAt = now;
      entry.lastCellularSeenAt = now;
      list.push(entry);
      if (list.length > 20) list.shift();
      write(adapter, PREFIX + "history_" + item.identity, list);
    }
    st.cellularUntil = cellularExpirations(list, st.whitelist, now);
  }
  function cellularExpirations(list, whitelist, now) {
    var until = Object.create(null);
    var recent = list.filter(function (entry) {
      return typeof entry.lastCellularSeenAt === "number" && entry.lastCellularSeenAt > now - HISTORY_MS && entry.lastCellularSeenAt <= now;
    });
    if (!recent.length) return until;
    whitelist.forEach(function (ip) {
      var key = canonical(ip);
      recent.forEach(function (entry) {
        if (entry.ip === key || sameC24(key, entry.ip)) until[ip] = Math.max(until[ip] || 0, entry.lastCellularSeenAt + HISTORY_MS);
      });
    });
    return until;
  }

  function request(adapter, item, timeout) {
    var url = API_BASE + encodeURIComponent(item.token) + "/add" + (slotPresent(item.slot) ? "?slot=" + item.slot : "");
    // Some client bridges never call back on a connection failure.
    var timer;
    var timed = new Promise(function (resolve,reject) {
      timer = setTimeout(function () { reject(new Error("timeout")); },timeout);
      adapter.request(url,timeout).then(resolve,reject);
    });
    return timed.then(function (response) {
      clearTimeout(timer);
      return normalize(Number(response && response.status) || 0, response && response.text, item.slot);
    }, function (cause) {
      clearTimeout(timer);
      var detail = String(cause && (cause.message || cause.error) || cause);
      if (/timed?\s*out|超时|-1001/i.test(detail)) return error("timeout", "请求超时");
      return error("network", /no route|unreachable|offline|not connected|离线/i.test(detail) ? "网络不可达" : "连接失败");
    });
  }
  function reportAll(adapter, items, deadline, policy) {
    var cursor = 0, results = new Array(items.length), queue = [];
    items.forEach(function (item) {
      if (item.error) results[item.index] = item.error;
      else queue.push({item:item, attempts:0, readyAt:0});
    });
    // Retries join the tail. A slow pair cannot spend the budget on retries before machine #3 starts.
    function run() {
      if (cursor >= queue.length) return Promise.resolve();
      var job = queue[cursor++], item = job.item;
      var delay = job.readyAt - Date.now();
      return (delay > 0 ? adapter.sleep(delay) : Promise.resolve()).then(function () {
        var remaining = deadline - Date.now();
        if (remaining < 100) {
          if (!results[item.index]) results[item.index] = error("timeout", "等待上报超时");
          return;
        }
        job.attempts++;
        return request(adapter, item, Math.min(policy.requestMs,remaining)).then(function (st) {
          results[item.index] = st;
          if (st.error) st.attempts = job.attempts;
          var retry = st.kind === "network" || st.kind === "timeout" || st.kind === "server";
          job.readyAt = Date.now() + 500 * job.attempts;
          if (retry && job.attempts < policy.attempts && job.readyAt + 100 < deadline) queue.push(job);
        }).catch(function () {
          results[item.index] = error("schema", "服务返回的数据异常");
        });
      }).then(run);
    }
    var jobs = [];
    for (var i = 0; i < Math.min(2, queue.length); i++) jobs.push(run());
    return Promise.all(jobs).then(function () { return results; });
  }
  function keys(config, network) {
    var networkId = fingerprint(network);
    return {identity: config.identity, networkId: networkId, expected:config.items.map(function (item) { return {identity:item.identity,slot:item.slot}; }), cache: PREFIX + "cache_" + config.identity + "_" + networkId};
  }
  function recent(ts, now) {
    return Number.isFinite(ts) && ts > 0 && ts <= now && now - ts < HISTORY_MS;
  }
  function restoreStatus(st, result, now) {
    if (!st || st.currentIp && !address(st.currentIp)) return false;
    if (st.error) return typeof st.error === "string" && st.applied === false;
    if (typeof st.enabled !== "boolean" || !Array.isArray(st.whitelist) || !st.slotOf ||
        typeof st.slotOf !== "object" || Array.isArray(st.slotOf) || !validSlot(st.limit)) return false;
    var match = membership(st, result.slot);
    if (!match || match.applied !== st.applied) return false;
    Object.assign(st, match);
    // Earlier v2 snapshots embedded the full observation history in each result.
    if (!st.cellularUntil && Array.isArray(result.history)) {
      var records = result.history.filter(function (entry) { return entry && address(entry.ip) && recent(entry.lastSeenAt, now); });
      st.cellularUntil = cellularExpirations(records, st.whitelist, now);
    }
    return true;
  }
  function loadCache(adapter, key, now) {
    var cache = read(adapter, key.cache);
    if (!cache || cache.version !== VERSION || cache.identity !== key.identity || cache.networkId !== key.networkId ||
        !recent(cache.ts,now) || !Array.isArray(cache.outlets) || !cache.outlets.every(address) ||
        !Array.isArray(cache.results) || cache.totalCount !== cache.results.length || cache.totalCount !== key.expected.length ||
        cache.setup !== (cache.totalCount === 0)) return null;
    var count = 0;
    for (var i = 0; i < cache.results.length; i++) {
      var result = cache.results[i], expected = key.expected[i];
      if (!result || result.identity !== expected.identity || result.slot !== expected.slot || !restoreStatus(result.st,result,now)) return null;
      if (result.st.applied) count++;
      var previous = result.previous;
      if (previous && (!recent(previous.ts,now) || !restoreStatus(previous.st,result,now) || !previous.st.applied)) delete result.previous;
    }
    if (cache.okCount !== count || cache.allOk !== (count > 0 && count === cache.totalCount)) return null;
    if (!recent(cache.lastSuccessAt,now)) cache.lastSuccessAt = null;
    return cache;
  }
  function status(state) {
    if (state.refreshing) return "busy";
    if (state.setup) return "setup";
    if (state.allOk) return "success";
    if (state.okCount > 0) return "partial";
    var results = state.results || [];
    if (results.length && results.every(function (result) { return result.st.kind === "config"; })) return "config";
    if (results.length && results.every(function (result) { return result.st.error; })) return "error";
    if (results.length && results.every(function (result) { return result.st.enabled === false && !result.st.error; })) return "disabled";
    return "inactive";
  }
  function buildState(results, key) {
    var okCount = results.filter(function (result) { return result.st.applied === true; }).length;
    var outlets = [];
    results.forEach(function (result) { if (result.st.currentIp && outlets.indexOf(result.st.currentIp) === -1) outlets.push(result.st.currentIp); });
    return {version: VERSION, identity: key.identity, networkId: key.networkId, ts: Date.now(), setup: !results.length,
      okCount: okCount, totalCount: results.length, allOk: results.length > 0 && okCount === results.length,
      outlets: outlets, results: results};
  }
  function refresh(adapter, config, options) {
    options = options || {};
    var key = keys(config, adapter.network), started = Date.now();
    if (!config.items.length) return Promise.resolve(buildState([],key));
    if (inFlight[key.cache]) return inFlight[key.cache];
    var budget = options.background ? 80000 : 45000;
    var deadline = started + budget;
    var policy = {requestMs: options.background ? 25000 : 20000, attempts: options.background ? 3 : 2};
    var leaseKey = key.cache + "_lease", owner = String(started) + "-" + Math.random();
    var claimed = false;
    function acquire(joining, delay) {
      var now = Date.now(), lease = read(adapter, leaseKey);
      if (lease && lease.until > now && lease.until <= now + 81000) {
        // Panels never poll. If a panel started first, a background task still needs its result for alerts.
        if (!options.background || lease.background !== false || now + delay >= deadline) return Promise.resolve({refreshing:true});
        return adapter.sleep(Math.min(delay, lease.until - now)).then(function () {
          return acquire(lease.owner, Math.min(2000, delay * 2));
        });
      }
      var cached = loadCache(adapter, key, now);
      var joined = joining && cached && cached.runId === joining;
      if (joined || !options.force && cached && now - cached.ts < (cached.allOk ? SUCCESS_MS : FAILURE_MS)) {
        cached.fromCache = true;
        return Promise.resolve(cached);
      }
      // KV writes have no compare-and-swap. Verify ownership and release only our own lease.
      write(adapter, leaseKey, {owner:owner, until:deadline + 1000, background:!!options.background});
      var acquired = read(adapter, leaseKey);
      if (acquired && acquired.owner !== owner && acquired.until > now) return Promise.resolve({refreshing:true});
      claimed = true;
      return reportAll(adapter, config.items, deadline, policy).then(function (statuses) {
        return finish(statuses,cached);
      });
    }
    function release() {
      delete inFlight[key.cache];
      if (!claimed) return;
      var current = read(adapter, leaseKey);
      if (current && current.owner === owner) write(adapter, leaseKey, null);
    }
    function finish(statuses,cached) {
      var now = Date.now();
      var results = config.items.map(function (item,index) {
        var st = statuses[index], old = cached && cached.results[index];
        var result = {index:index, identity:item.identity, slot:item.slot, st:st};
        if (st.whitelist) observe(adapter,item,st,adapter.cellular);
        if (st.error && old) {
          var previous = old.st.applied ? {ts:old.lastSuccessAt || cached.ts, st:old.st} : old.previous;
          if (previous && recent(previous.ts,now)) result.previous = previous;
        }
        return result;
      });
      var state = buildState(results, key);
      state.runId = owner;
      state.startedAt = started;
      state.lastSuccessAt = state.allOk ? state.ts : cached && recent(cached.lastSuccessAt,now) ? cached.lastSuccessAt : null;
      saveCache(adapter, key.cache, state);
      return state;
    }
    var promise = acquire(null,500);
    inFlight[key.cache] = promise;
    return promise.then(function (state) { release(); return state; }, function (cause) { release(); throw cause; });
  }
  function capacity(st) {
    return st.whitelist.length + "/" + (st.limit === null ? "?" : st.limit);
  }
  function describe(result) {
    var st = result.st;
    if (st.error) {
      var attempts = st.attempts > 1 ? " · 已尝试 " + st.attempts + " 次" : "";
      var slot = slotPresent(result.slot) ? " · 📌" + result.slot : "";
      return st.error + attempts + slot + "\n" + recovery(st.kind);
    }
    if (!st.enabled) return "请在控制台启用防火墙";
    if (st.slotMismatch) return "固定槽位 📌" + result.slot + " 未生效，请核对控制台";
    if (!st.applied) return "当前出口未在名单中，请刷新重试";
    return "白名单 " + capacity(st);
  }
  function notify(adapter, config, state) {
    if (state.refreshing || !adapter.notify) return;
    var noticeKey = PREFIX + "notice_" + config.identity;
    var prior = read(adapter, noticeKey), now = Date.now();
    var startedAt = state.startedAt || state.ts;
    if (prior && prior.startedAt > startedAt && prior.startedAt <= now) return;
    var signature = fingerprint(JSON.stringify(state.results.map(function (result) {
      var st = result.st;
      return [result.identity,result.slot,st.applied,st.enabled,canonical(st.currentIp),st.kind,st.status,st.error || (st.slotMismatch ? "slot" : "")];
    })) + (state.setup ? "setup" : ""));
    var changed = !prior || prior.signature !== signature;
    var due = !prior || !state.allOk && now - prior.alertAt >= ALERT_MS;
    if (!changed && !due) {
      if (prior.networkId !== state.networkId) {
        prior.startedAt = startedAt;
        prior.networkId = state.networkId;
        write(adapter, noticeKey, prior);
      }
      return;
    }
    var labels = {success:"已加白",partial:"部分加白",disabled:"未启用",error:"更新失败",inactive:"未生效",config:"配置错误",setup:"等待配置"};
    var title = "po0 防火墙", subtitle = labels[status(state)] + (state.setup ? "" : " " + state.okCount + "/" + state.totalCount);
    if (prior && !prior.allOk && state.allOk) subtitle = "已恢复 · " + subtitle;
    var body = state.results.filter(function (result) { return state.allOk || !result.st.applied; }).map(function (result) {
      return (state.totalCount > 1 ? "#" + (result.index + 1) + " · " : "") + describe(result);
    }).join("\n");
    if (state.setup) body = "请在模块设置中填写防火墙 Token";
    else if (state.allOk) body = adapter.label + " · " + body;
    try {
      adapter.notify(redact(title, config.items), redact(subtitle, config.items), redact(body, config.items));
      write(adapter, noticeKey, {signature:signature, allOk:state.allOk, alertAt:now, startedAt:startedAt, networkId:state.networkId});
    } catch (e) {}
  }
  return {parse:parse, redact:redact, message:message, error:error, recovery:recovery, fingerprint:fingerprint,
    sameC24:sameC24, address:address, slotPresent:slotPresent, refresh:refresh, notify:notify, status:status,
    describe:describe, capacity:capacity, keys:keys, history:history, version:VERSION};
})();

/* Surge / Stash / Shadowrocket / Loon / Quantumult X adapter. */
var INLINE_TOKENS = "";
var activeConfig = {items:[]};
var completed = false;
var isQX = typeof $task !== "undefined";
var isLoon = typeof $loon !== "undefined";

function panelText(value) { return FWCore.message(value,activeConfig.items); }
function getArgumentTokens() {
  if (typeof $argument === "undefined" || $argument === null) return "";
  if (typeof $argument === "object") return String($argument.tokens || "");
  var argument = String($argument).replace(/^["']|["']$/g, "");
  if (argument.charAt(0) === "{") {
    try { return String(JSON.parse(argument).tokens || ""); }
    catch (cause) { throw new Error("参数 JSON 格式不正确，请重新填写 tokens"); }
  }
  var pairs = argument.split("&");
  for (var i = 0; i < pairs.length; i++) {
    if (pairs[i].indexOf("tokens=") === 0) {
      try { return decodeURIComponent(pairs[i].slice(7)); }
      catch (cause) { throw new Error("参数编码不正确，请重新填写 tokens"); }
    }
  }
  return argument.indexOf("pgnfw_") === 0 ? argument : "";
}
function createSurgeAdapter() {
  var network = typeof $network !== "undefined" && $network || {}, wifi = network.wifi || {};
  var v4 = network.v4 || {}, v6 = network.v6 || {};
  var iface = v4.primaryInterface || v6.primaryInterface || "";
  var cellular = /^pdp_ip/.test(iface);
  return {
    cellular:cellular,
    label:cellular ? "📶 蜂窝网络" : wifi.ssid ? "Wi-Fi" : iface ? "接口 " + iface : "网络未知",
    network:JSON.stringify([wifi.ssid || "",wifi.bssid || "",v4.primaryInterface || "",v4.primaryAddress || "",v4.primaryRouter || "",v6.primaryInterface || "",v6.primaryAddress || "",cellular]),
    read:function (key) {
      var value = isQX ? $prefs.valueForKey(key) : typeof $persistentStore !== "undefined" ? $persistentStore.read(key) : null;
      return value ? JSON.parse(value) : null;
    },
    write:function (key,value) {
      var encoded = JSON.stringify(value);
      if (isQX) $prefs.setValueForKey(encoded,key);
      else if (typeof $persistentStore !== "undefined") $persistentStore.write(encoded,key);
    },
    remove:function (key) {
      // These clients provide no common delete API. Release retained cache payloads by overwriting with null.
      if (isQX) $prefs.setValueForKey("null",key);
      else if (typeof $persistentStore !== "undefined") $persistentStore.write("null",key);
    },
    readTokens:function () {
      return isQX ? $prefs.valueForKey("po0fw_tokens") : typeof $persistentStore !== "undefined" ? $persistentStore.read("po0fw_tokens") : "";
    },
    sleep:function (milliseconds) { return new Promise(function (resolve) { setTimeout(resolve,milliseconds); }); },
    request:function (url,timeout) {
      var options = {url:url,body:"",headers:{"Content-Type":"application/json"},policy:"DIRECT",timeout:isQX || isLoon ? timeout : timeout / 1000};
      if (isQX) {
        options.method = "POST";
        return $task.fetch(options).then(function (response) { return {status:response.statusCode,text:response.body}; });
      }
      return new Promise(function (resolve,reject) {
        if (typeof $httpClient === "undefined") { reject(new Error("当前客户端不支持 HTTP 脚本")); return; }
        $httpClient.post(options,function (cause,response,body) {
          if (cause) reject(new Error(typeof cause === "object" ? cause.message || cause.error || "网络请求失败" : String(cause)));
          else resolve({status:response && (response.status || response.statusCode),text:body});
        });
      });
    },
    notify:function (title,subtitle,body) {
      if (isQX) $notify(title,subtitle,body);
      else if (typeof $notification !== "undefined") $notification.post(title,subtitle,body);
    },
  };
}
var PANEL_THEME = {
  success:{label:"已加白",icon:"checkmark.shield.fill",color:"#3B82B8"},
  partial:{label:"部分加白",icon:"exclamationmark.shield.fill",color:"#C17934"},
  disabled:{label:"未启用",icon:"exclamationmark.shield.fill",color:"#C17934"},
  error:{label:"更新失败",icon:"exclamationmark.shield.fill",color:"#D35C5C"},
  inactive:{label:"未生效",icon:"exclamationmark.shield.fill",color:"#D35C5C"},
  config:{label:"配置错误",icon:"gearshape.fill",color:"#D35C5C"},
  busy:{label:"刷新中",icon:"arrow.clockwise",color:"#3B82B8"},
  setup:{label:"等待配置",icon:"gearshape.fill",color:"#3B82B8"},
};
function panelClock(value) {
  var date = new Date(value || Date.now());
  function two(number) { return number < 10 ? "0" + number : String(number); }
  return two(date.getHours()) + ":" + two(date.getMinutes());
}
function lastSuccess(value) {
  var minutes = Math.max(0,Math.floor((Date.now() - value) / 60000));
  return minutes < 1 ? "刚刚" : minutes < 60 ? minutes + " 分钟前" : Math.floor(minutes / 60) + " 小时前";
}
function panelEntries(lines, st, previous) {
  var now = Date.now(), first = previous ? null : st.localIp;
  function append(ip) {
    var tags = [];
    if (ip === first) tags.push("本机");
    if (FWCore.slotPresent(st.slotOf[ip])) tags.push("📌" + st.slotOf[ip]);
    if (st.cellularUntil && st.cellularUntil[ip] > now) tags.push("📶");
    lines.push(ip + (tags.length ? " · " + tags.join(" · ") : ""));
  }
  if (first) append(first);
  st.whitelist.forEach(function (ip) { if (ip !== first) append(ip); });
}
function buildPanel(state,adapter) {
  var theme = PANEL_THEME[FWCore.status(state)], content = [];
  var single = state.totalCount === 1;
  var checked = (state.fromCache ? "缓存 " : state.allOk ? "更新 " : "检查 ") + panelClock(state.ts);
  if (state.refreshing) content = [adapter.label + " · 稍后刷新查看结果"];
  else if (state.setup) content = ["请在模块设置中填写 Token","多台用逗号分隔，固定槽位 Token@0"];
  else {
    var outlet = state.outlets.length > 1 ? state.outlets.length + " 个出口" : state.outlets[0] ? "出口  " + state.outlets[0] : "";
    var network = outlet ? outlet + " · " + adapter.label : adapter.label;
    if (single && state.results[0].st.error) network += " · " + checked;
    content.push(network);
    state.results.forEach(function (result,index) {
      var st = result.st, number = single ? "" : " #" + (index + 1);
      if (index) content.push("");
      if (st.error) {
        content.push((single ? "" : "白名单" + number + " · ") + FWCore.describe(result));
        if (state.outlets.length > 1 && st.currentIp) content.push("出口  " + st.currentIp);
        if (result.previous) {
          content.push("上次成功名单 · " + lastSuccess(result.previous.ts));
          panelEntries(content,result.previous.st,true);
        }
      } else {
        var header = "白名单" + number + " " + FWCore.capacity(st);
        if (single) header += " · " + checked;
        else if (!st.applied) header += st.enabled ? " · 未生效" : " · 未启用";
        content.push(header);
        if (state.outlets.length > 1 && st.currentIp) content.push("出口  " + st.currentIp);
        if (!st.applied) content.push(FWCore.describe(result));
        if (!st.whitelist.length) content.push("暂无白名单记录");
        panelEntries(content,st,false);
      }
    });
    if (!single) content.push(checked);
    if (!state.allOk && state.lastSuccessAt && !(single && state.results[0].previous)) {
      content.push("最近全部成功 · " + lastSuccess(state.lastSuccessAt));
    }
  }
  var count = state.setup || state.refreshing ? "" : " " + state.okCount + "/" + state.totalCount;
  return {title:"po0 防火墙 · " + theme.label + count, content:FWCore.redact(content.join("\n"),activeConfig.items),
    icon:theme.icon, "icon-color":theme.color};
}
function complete(panel) {
  if (completed) return;
  completed = true;
  if (isQX) $done(); else $done(panel);
}
Promise.resolve().then(function () {
  var adapter = createSurgeAdapter();
  var raw = getArgumentTokens() || adapter.readTokens() || INLINE_TOKENS;
  activeConfig = FWCore.parse(raw);
  var panel = typeof $input !== "undefined" && $input && $input.purpose === "panel";
  var generic = typeof $script !== "undefined" && $script && $script.type === "generic";
  var background = !panel && !generic;
  var force = background || typeof $trigger !== "undefined" && $trigger === "button";
  return FWCore.refresh(adapter,activeConfig,{background:background,force:force}).then(function (state) {
    if (background) FWCore.notify(adapter,activeConfig,state);
    complete(buildPanel(state,adapter));
  });
}).catch(function (cause) {
  complete({title:"po0 防火墙 · 配置或运行异常",content:panelText(cause && cause.message || cause) + "\n请检查模块参数后刷新",icon:"exclamationmark.shield.fill","icon-color":"#D35C5C"});
});
