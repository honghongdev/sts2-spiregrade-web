// 尖塔评鉴 · 编辑页与展示页共用的数据逻辑
// 榜单分两类：原始榜单（data/upstream，只读）和自建榜单（data/lists，可编辑）。
// 自建榜单可以“基于”某个原始榜单：有效评级 = 自建榜单条目 > 原始榜单 > "?"。

// 脚本出错时直接显示在页面上，不只是进浏览器控制台：
// 没有这个的话，一处小错就只能看到一片空白，完全没法定位。
window.addEventListener("error", (e) => showFatal(e.error?.stack || e.message));
window.addEventListener("unhandledrejection", (e) => showFatal(e.reason?.stack || String(e.reason)));

function showFatal(detail) {
  let box = document.getElementById("fatal");
  if (!box) {
    box = document.createElement("pre");
    box.id = "fatal";
    box.style.cssText = "margin:12px;padding:12px;border:1px solid #b23;border-radius:8px;" +
      "background:#fff4f4;color:#811;white-space:pre-wrap;font-size:12px;line-height:1.5;z-index:99";
    document.body.prepend(box);
  }
  box.textContent = "页面出错了（把这段发给开发者）：\n" + detail;
}

const SG = (() => {
  const TIERS = ["S", "A", "B", "C", "D"];
  const ROWS = [...TIERS, "?"];
  const CHARACTER_NAMES = {
    ironclad: "铁甲战士", silent: "静默猎手", defect: "故障机器人",
    regent: "储君", necrobinder: "亡灵契约师", fool: "愚者",
  };
  const POOL_NAMES = { shared: "通用遗物", colorless: "无色卡", special: "特殊牌" };
  // 无色卡的通用梯度存在 cards.colorless 底下。角色底下也有某张无色卡的，是这个角色自己的看法
  // （目前只有猎人：无色卡最早就是按猎人视角评的），其余跟随通用——和 mod 的 RatingData.CharacterFor 一致
  const COLORLESS = "colorless";
  // 特殊牌：事件、任务卡池里玩家会拿进牌组的牌。没有「按角色覆盖」那一层，评级存在各自的卡池键（event、quest）底下，
  // 和 mod 的 RatingData.CharacterFor 一致；它们不属于任何角色，不能出现在角色下拉框里
  const SPECIAL = ["event", "quest"];

  async function loadJson(path) {
    const res = await fetch(path, { cache: "no-store" });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  }

  async function loadLocal() {
    const [catalog, state] = await Promise.all([loadJson("../data/catalog.json"), loadJson("/api/state")]);
    return {
      catalog,
      sources: state.sources,
      lists: state.lists,
      // 载入时的内容指纹，保存时带回去做乐观锁；没有就是空串，服务端会跳过校验
      versions: state.versions ?? {},
    };
  }

  function defaultMainLoader(path) {
    let pending;
    return () => pending ??= loadJson(path).catch(() => {
      pending = null;
      return null;
    });
  }

  function tidyComment(text) {
    return text.replace(/(?<=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]) +(?=[0-9A-Za-z+%\-])|(?<=[0-9A-Za-z+%\-]) +(?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g, "").trim();
  }

  function fnv1a(text) {
    if (!text) return "";
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return hash.toString(16).padStart(8, "0");
  }

  const localBackend = {
    loadDefaultMain: defaultMainLoader("../data/lists/main.json"),
    mode: "local",
    loadAll: loadLocal,
    async saveList(id, list, baseVersion) {
      // 带上页面载入时的版本：文件要是被别处改过，服务端会拒绝而不是让我们覆盖掉人家的改动
      const res = await fetch(`/api/lists/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Base-Version": baseVersion,
        },
        body: JSON.stringify(list),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(body.error || res.status);
        err.conflict = res.status === 409;
        throw err;
      }
      return { version: body.version };
    },
    async deleteList(id) {
      const res = await fetch(`/api/lists/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`删除失败：${res.status}`);
    },
    pollState: () => loadJson("/api/state"),
    flushUnload(id, list) {
      navigator.sendBeacon?.(`/api/lists/${encodeURIComponent(id)}`, JSON.stringify(list));
    },
  };

  function browserBackend() {
    let db, sources, memory, published;
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("spiregrade") : null;
    const clone = value => JSON.parse(JSON.stringify(value));
    const loadFiles = async (folder, ids) => Object.fromEntries(await Promise.all(
      ids.map(async id => [id, await loadJson(`./data/${folder}/${encodeURIComponent(id)}.json`)])
    ));

    function openDatabase() {
      return new Promise((resolve, reject) => {
        const request = indexedDB.open("spiregrade", 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore("lists");
          request.result.createObjectStore("meta");
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
    }

    function transaction(stores, mode, run) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(stores, mode);
        tx.onabort = () => reject(tx.error);
        const result = run(tx);
        tx.oncomplete = () => resolve(result?.result);
      });
    }

    async function readLists() {
      if (memory) return { lists: clone(memory), versions: {} };
      let keys, values;
      await transaction("lists", "readonly", tx => {
        const store = tx.objectStore("lists");
        keys = store.getAllKeys();
        values = store.getAll();
      });
      const lists = {}, versions = {};
      keys.result.forEach((id, i) => {
        const record = values.result[i];
        // 老数据库直接保存榜单，首次修改前按第 0 版读取。
        lists[id] = record.list ?? record;
        versions[id] = record.rev ?? 0;
      });
      lists.main = clone(published);
      return { lists, versions };
    }

    async function loadAll() {
      const [catalog, index] = await Promise.all([loadJson("./data/catalog.json"), loadJson("./data/index.json")]);
      sources = await loadFiles("upstream", index.sources);
      published = await loadJson("./data/lists/main.json");
      if (!memory) {
        try {
          db ??= await openDatabase();
          // 在同一写事务里把旧 main 移到个人榜。以后发布榜只从站点读取。
          await transaction(["lists", "meta"], "readwrite", tx => {
            const store = tx.objectStore("lists");
            const keys = store.getAllKeys();
            const old = store.get("main");
            old.onsuccess = () => {
              if (!old.result) return;
              const list = old.result.list ?? old.result;
              if (JSON.stringify(list) !== JSON.stringify(published)) {
                let n = 1;
                while (keys.result.includes("legacy-" + n)) n++;
                store.put({ list: { ...list, name: (list.name || "默认榜单") + "（旧版副本）" }, rev: 0 }, "legacy-" + n);
              }
              store.delete("main");
            };
            tx.objectStore("meta").put(true, "seeded");
          });
          return { catalog, sources, ...await readLists(), defaultMain: published };
        } catch {
          memory = { main: clone(published) };
        }
      }
      memory.main = clone(published);
      return { catalog, sources, ...await readLists(), defaultMain: published, memoryOnly: true };
    }

    return {
      mode: "browser",
      loadDefaultMain: async () => published ?? await loadJson("./data/lists/main.json"),
      loadAll,
      onChange(listener) { channel?.addEventListener("message", listener); },
      async saveList(id, list, baseRev = "") {
        if (id === "main") throw new Error("发布榜只读");
        const copy = clone(list);
        for (const key of ["cards", "relics"]) {
          if (!copy[key] || typeof copy[key] !== "object" || Array.isArray(copy[key])) copy[key] = {};
        }
        if (memory) {
          memory[id] = copy;
          return { version: "" };
        }
        let version, conflict;
        await transaction("lists", "readwrite", tx => {
          const store = tx.objectStore("lists");
          const current = store.get(id);
          current.onsuccess = () => {
            const serverRev = current.result ? current.result.rev ?? 0 : "";
            if (baseRev !== serverRev) {
              conflict = Object.assign(new Error("榜单已在其他标签页/窗口被修改"), { conflict: true, serverRev });
              return;
            }
            version = current.result ? serverRev + 1 : 0;
            store.put({ list: copy, rev: version }, id);
          };
        });
        if (conflict) throw conflict;
        channel?.postMessage({ id, version });
        return { version };
      },
      async deleteList(id) {
        if (id === "main") throw new Error("发布榜只读");
        if (memory) delete memory[id];
        else {
          await transaction("lists", "readwrite", tx => tx.objectStore("lists").delete(id));
          channel?.postMessage({ id });
        }
      },
      async pollState() { return { sources, ...await readLists() }; },
      flushUnload(id, list, version) { return this.saveList(id, list, version); },
    };
  }

  const backendMode = globalThis.SG_BACKEND ||
    (typeof document !== "undefined" && document.documentElement?.dataset?.backend) || "local";
  const backend = backendMode === "browser" ? browserBackend() : localBackend;
  const loadAll = () => backend.loadAll();
  const isVolatileBackend = (state, mode = backend.mode) => mode === "browser" && state.memoryOnly === true;

  function loadImage(img, local, cdn) {
    function placeholder() {
      const span = document.createElement("span");
      span.className = "noimg";
      span.textContent = img.alt;
      img.replaceWith(span);
    }
    function tryCdn() {
      img.onerror = placeholder;
      if (cdn) img.src = cdn;
      else placeholder();
    }
    // 本地服务把 data/ 放在上一级；静态站把 data/ 和页面放在同一目录，构建时已把卡图一起打包。
    if (local) {
      img.onerror = tryCdn;
      img.src = backend.mode === "local" ? `../data/${local}` : `./data/${local}`;
    } else tryCdn();
  }

  function loadPref(key, fallback) {
    try { return localStorage.getItem(`spiregrade.${key}`) ?? fallback; } catch { return fallback; }
  }
  function savePref(key, value) {
    try { localStorage.setItem(`spiregrade.${key}`, value); } catch { /* 忽略 */ }
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function formatDesc(s) {
    return escapeHtml(s ?? "")
      .replace(/\[gold\](.*?)\[\/gold\]/g, '<span class="kw">$1</span>')
      // 卡面里的图标是 [img]res://….png[/img]，不处理的话那串路径会原样显示出来。
      // 能量图标换成符号，其余图标直接去掉。
      .replace(/\[img\][^\[]*energy[^\[]*\[\/img\]/gi, '<span class="kw">⚡</span>')
      .replace(/\[img\][\s\S]*?\[\/img\]/g, "")
      .replace(/\[\/?[a-z_]+\]/g, "")
      .replace(/\n/g, "<br>");
  }

  function tierColor(t) {
    return `var(--tier-${t === "?" ? "Q" : t})`;
  }

  function readHashData(hash = location.hash) {
    return new URLSearchParams(hash.replace(/^#/, "")).get("data") || "";
  }

  async function encodeShareData(model, scope = "all") {
    const snap = model.exportSnapshot();
    if (scope === "character") {
      const char = model.character;
      if (model.kind === "cards") {
        snap.cards = { [char]: snap.cards[char] || {} };
        snap.relics = {};
        snap.relics_by_character = {};
      } else {
        const visible = new Set(model.items().map(item => item.id));
        const relevant = bucket => Object.fromEntries(Object.entries(bucket || {}).filter(([id]) => visible.has(id)));
        snap.cards = {};
        snap.relics = relevant(snap.relics);
        snap.relics_by_character = model.relicView ? { [char]: relevant(snap.relics_by_character?.[char]) } : {};
      }
    }
    function group(bucket = {}) {
      const groups = {};
      const sorted = Object.entries(bucket).sort(([, a], [, b]) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
      for (const [id, e] of sorted) {
        if (TIERS.includes(e.tier)) (groups[e.tier] ??= []).push(id);
      }
      return groups;
    }
    const compact = { v: 1, n: snap.name, k: model.kind, ch: model.character, c: {}, r: group(snap.relics), rc: {} };
    for (const [pool, cards] of Object.entries(snap.cards)) {
      const tiers = group(cards);
      if (Object.keys(tiers).length) compact.c[pool] = tiers;
    }
    for (const [char, entries] of Object.entries(snap.relics_by_character || {})) {
      const tiers = group(Object.fromEntries(Object.entries(entries).filter(([id, e]) => e.tier !== snap.relics[id]?.tier)));
      if (Object.keys(tiers).length) compact.rc[char] = tiers;
    }
    const stream = new Blob([JSON.stringify(compact)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    return btoa(Array.from(bytes, b => String.fromCharCode(b)).join("")).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }

  async function decodeShareData(token, catalog) {
    const limit = 1024 * 1024;
    if (token.length > 2 * limit || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error("分享链接格式无效");
    const bytes = Uint8Array.from(atob(token.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new Error("分享榜单过大");
      }
      chunks.push(value);
    }
    const data = JSON.parse(await new Blob(chunks).text());
    if (data?.v !== 1) throw new Error("无法识别分享链接版本");
    function unpack(groups) {
      const bucket = Object.create(null);
      for (const tier of TIERS) {
        const ids = groups[tier] ?? [];
        if (!Array.isArray(ids)) throw new Error("分享榜单档位无效");
        ids.forEach((id, rank) => { if (typeof id === "string") bucket[id] = { tier, rank }; });
      }
      return bucket;
    }
    const pools = groups => Object.fromEntries(Object.entries(groups).map(([pool, tiers]) => [pool, unpack(tiers)]));
    const { name, cleaned } = Model.prototype.parseImportPayload.call({ catalog }, {
      name: data.n, cards: pools(data.c ?? {}), relics: unpack(data.r ?? {}), relics_by_character: pools(data.rc ?? {}),
    });
    return { name, ...cleaned, kind: ["cards", "relics"].includes(data.k) ? data.k : "cards",
      character: Object.hasOwn(CHARACTER_NAMES, data.ch) ? data.ch : "silent" };
  }

  const longShareUrl = url => url.length > 3000;

  function setupShareDialog(_model) {
    // 分享链接功能已移除，保留空函数避免调用报错
  }

  class Model {
    constructor(data) {
      Object.assign(this, data); // catalog, sources, lists, versions
      this.defaultMain = data.defaultMain ?? null;
      this.colorlessIds = new Set(this.catalog.cards.filter((c) => c.color === COLORLESS).map((c) => c.id));
      this.specialColor = new Map(this.catalog.cards.filter((c) => SPECIAL.includes(c.color)).map((c) => [c.id, c.color]));
      this.kind = "cards";
      this.character = "silent";
      // 遗物页是否按当前角色的专属梯度编辑。默认是：选了哪个角色就看哪个角色，和游戏里一致；
      // false 是通用梯度（不分角色的那套）
      this.relicByCharacter = loadPref("relicByCharacter", "1") !== "0";
      this.sel = null; // "source:<id>" 或 "list:<id>"
    }

    loadShared(decoded) {
      const { name, cards, relics, relics_by_character } = decoded;
      this.shared = { name: name || "分享榜单", cards, relics, relics_by_character };
      this.select("share:url");
      if (this.characters().includes(decoded.character)) this.character = decoded.character;
      if (["cards", "relics"].includes(decoded.kind)) this.kind = decoded.kind;
    }

    get selectedList() { return this.selType === "share" ? this.shared : this.list; }

    // 榜单选择
    // 原始榜单（data/upstream）只是内部底稿，不再给用户选：界面上只有「默认榜单」和自建榜单。
    options() {
      const entries = Object.entries(this.lists);
      const main = entries.find(([id]) => id === "main");
      const rest = entries.filter(([id]) => id !== "main");
      return [
        ...(this.shared ? [{ key: "share:url", type: "share", id: "url", name: `分享：${this.shared.name}` }] : []),
        ...(main ? [{ key: "list:main", type: "list", id: "main", name: main[1].name || "默认榜单" }] : []),
        ...rest.map(([id, l]) => ({ key: `list:${id}`, type: "list", id, name: l.name || id })),
      ];
    }
    select(key) {
      const opts = this.options();
      this.sel = (opts.find((o) => o.key === key)
        ?? opts.find((o) => o.key === "list:main")
        ?? opts.find((o) => o.type === "list")
        ?? opts[0])?.key ?? null;
      return this.sel;
    }
    get selType() { return this.sel?.split(":")[0]; }
    get selId() { return this.sel?.slice(this.sel.indexOf(":") + 1); }
    get list() { return this.selType === "list" ? this.lists[this.selId] : null; }
    get published() { return backend.mode === "browser" && this.sel === "list:main"; }
    get editable() { return !!this.list && !this.published; }
    get canEdit() { return this.editable || this.published; }

    pageLink(path, hash = "") {
      const query = new URLSearchParams({ list: this.sel, character: this.character, kind: this.kind,
        personal: this.relicByCharacter ? "1" : "0" });
      return path + "?" + query + (this.selType === "share" ? hash : "");
    }

    readView(search) {
      const params = new URLSearchParams(search);
      if (this.characters().includes(params.get("character"))) this.character = params.get("character");
      if (["cards", "relics"].includes(params.get("kind"))) this.kind = params.get("kind");
      if (params.has("personal")) this.relicByCharacter = params.get("personal") === "1";
    }
    get baseId() { return this.selType === "source" ? this.selId : this.list?.base || null; }
    get base() { return this.baseId ? this.sources[this.baseId] : null; }
    selName() {
      if (this.selType === "source") return this.sources[this.selId]?.source || this.selId;
      return this.selectedList?.name || this.selId;
    }
    baseName() { return this.base?.source || this.baseId; }

    /// 遗物按哪个角色的专属梯度看；空串是通用梯度。卡牌页恒为空串。
    // 原始榜单是只读的、没有专属层，恒为通用。所有角色（包括猎人）都可以有自己的专属层。
    get relicView() {
      return this.kind === "relics" && this.relicByCharacter && this.selectedList
        ? this.character : "";
    }

    /// 卡牌存在 cards 的哪个键底下：角色卡是当前角色；无色卡是当前角色自己评过就用角色的，否则用通用的
    cardKey(id) {
      if (this.specialColor.has(id)) return this.specialColor.get(id);
      if (!this.colorlessIds.has(id) || this.selectedList?.cards?.[this.character]?.[id]) return this.character;
      return COLORLESS;
    }
    /// 是不是特殊牌（事件、任务卡池）
    isSpecial(item) { return SPECIAL.includes(item.color); }
    /// 当前角色自己评过几张无色卡（页头提示用）
    ownColorlessCount() {
      return Object.keys(this.selectedList?.cards?.[this.character] ?? {}).filter((id) => this.colorlessIds.has(id)).length;
    }

    // 评级查询
    /// 「底下那一层」的评级：卡牌和通用遗物是原始榜单；角色专属遗物的底下一层是本榜单的通用梯度
    /// ——专属梯度里没单独评过的遗物，游戏里就是退回通用梯度显示（mod 的 RatingData.RelicField）。
    baseTier(id) {
      if (this.relicView) return this.selectedList?.relics?.[id]?.tier || this.sourceRelicTier(id);
      const b = this.base;
      if (!b) return null;
      return (this.kind === "cards" ? b.cards?.[this.cardKey(id)]?.[id] : b.relics?.[id]) ?? null;
    }
    sourceRelicTier(id) { return this.base?.relics?.[id] ?? null; }
    bucket(create = false, id = null) {
      const l = this.selectedList;
      if (!l) return {};
      l.cards ??= {};
      l.relics ??= {};
      if (this.kind === "relics") {
        const view = this.relicView;
        if (!view) return l.relics;
        if (!l.relics_by_character?.[view] && create) (l.relics_by_character ??= {})[view] = {};
        return l.relics_by_character?.[view] ?? {};
      }
      const key = this.cardKey(id);
      if (!l.cards[key] && create) l.cards[key] = {};
      return l.cards[key] ?? {};
    }
    entry(id) { return this.bucket(false, id)[id] ?? null; }

    /// 原始榜单里这一条的评论和升级判断，没写过自己的时候拿它当编辑框的底稿。取不到就返回空对象。
    baseEntry(id) {
      // 角色专属遗物的底稿是通用梯度的评论（本榜单写过的优先，其次原始榜单）
      if (this.relicView) {
        const own = this.selectedList?.relics?.[id]?.comment;
        return own ? { comment: own } : (this.base?.relic_notes?.[id] ?? {});
      }
      const b = this.base;
      if (!b) return {};
      const notes = this.kind === "cards" ? b.card_notes?.[this.cardKey(id)] : b.relic_notes;
      return notes?.[id] ?? {};
    }

    /// 实际生效的评论：玩家写过就用玩家的，否则用原榜单的
    comment(id) { return this.entry(id)?.comment ?? this.baseEntry(id).comment ?? ""; }
    tier(id) { return this.entry(id)?.tier || this.baseTier(id) || "?"; }

    upgrade(id) {
      const value = this.entry(id)?.upgrade || this.baseEntry(id).upgrade;
      return value === "good" ? value : "";
    }

    async ensureDefaultMain() {
      this.defaultMain ??= await backend.loadDefaultMain();
    }

    buildDefaultRatings() {
      if (!this.defaultMain) throw new Error("无法读取默认榜单，请重试。");
      const main = this.defaultMain;
      const base = this.sources[main.base] || {};
      const basic = (items, rarity) => new Set(items.filter(it => it.rarity_zh === rarity).map(it => it.id));
      const basicCards = basic(this.catalog.cards, "基础");
      const basicRelics = basic(this.catalog.relics, "初始遗物");
      function combine(tiers = {}, own = {}, skip, notes = {}) {
        const result = {};
        for (const id of new Set([...Object.keys(tiers), ...Object.keys(notes), ...Object.keys(own)])) {
          if (skip.has(id)) continue;
          const lower = typeof tiers[id] === "string" ? { tier: tiers[id] } : tiers[id];
          result[id] = {
            tier: own[id]?.tier || lower?.tier || "",
            comment: tidyComment(own[id]?.comment || notes[id]?.comment || lower?.comment || ""),
            upgrade: own[id]?.upgrade || notes[id]?.upgrade || lower?.upgrade || "",
          };
        }
        return result;
      }
      const cards = {};
      for (const pool of new Set(this.catalog.cards.map(it => it.color))) {
        cards[pool] = combine(base.cards?.[pool], main.cards?.[pool], basicCards, base.card_notes?.[pool]);
      }
      const relics = combine(base.relics, main.relics, basicRelics, base.relic_notes);
      const relics_by_character = {};
      for (const [char, own] of Object.entries(main.relics_by_character || {})) {
        relics_by_character[char] = combine({}, own, basicRelics);
      }
      return { cards, relics, relics_by_character, basicCards, basicRelics };
    }

    exportPlayerNotes() {
      const snap = this.exportSnapshot();
      const def = this.buildDefaultRatings();
      const now = new Date();
      const updated = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
      const notes = { schema_version: 2, updated, cards: {}, relics: {}, relics_by_character: {} };
      const counts = { cards: 0, relics: 0, relicChars: 0 };
      function diff(cur, preset = {}) {
        const entry = {};
        if (cur.tier && cur.tier !== preset.tier) {
          entry.tier = cur.tier;
          entry.base_tier = preset.tier || "";
        }
        const comment = tidyComment(cur.comment || "");
        if (comment && comment !== preset.comment) {
          entry.comment = comment;
          entry.base_comment = fnv1a(preset.comment);
        }
        return entry;
      }
      for (const [pool, cards] of Object.entries(snap.cards)) {
        for (const [id, cur] of Object.entries(cards)) {
          if (def.basicCards.has(id)) continue;
          const preset = def.cards[pool]?.[id];
          const entry = diff(cur, preset);
          // 局部榜单里缺升级字段只表示没评，只有完整快照或主动取消才覆盖游戏建议。
          const ratedUpgrade = cur.upgrade || snap.complete || snap.cancelled?.[pool]?.includes(id);
          if (ratedUpgrade && (cur.upgrade || "") !== (preset?.upgrade || "")) {
            entry.upgrade = cur.upgrade || "none";
            entry.base_upgrade = preset?.upgrade || "";
          }
          if (Object.keys(entry).length) {
            (notes.cards[pool] ??= {})[id] = { ...entry, updated };
            counts.cards++;
          }
        }
      }
      for (const [id, cur] of Object.entries(snap.relics)) {
        if (def.basicRelics.has(id)) continue;
        const entry = diff(cur, def.relics[id]);
        if (Object.keys(entry).length) {
          notes.relics[id] = { ...entry, updated };
          counts.relics++;
        }
      }
      for (const char of this.characters()) {
        const own = snap.relics_by_character?.[char] || {};
        const preset = def.relics_by_character[char] || {};
        for (const id of new Set([...Object.keys(own), ...Object.keys(snap.complete ? preset : {})])) {
          if (def.basicRelics.has(id)) continue;
          const want = {}, below = {};
          for (const key of ["tier", "comment"]) {
            want[key] = own[id]?.[key] || (snap.complete ? snap.relics[id]?.[key] : undefined);
            below[key] = preset[id]?.[key] || notes.relics[id]?.[key] || def.relics[id]?.[key];
          }
          const entry = diff(want, below);
          if (Object.keys(entry).length) {
            (notes.relics_by_character[char] ??= {})[id] = { ...entry, updated };
            counts.relicChars++;
          }
        }
      }
      // 只对原来有差异或主动点过恢复、现在已无差异的字段发恢复指令。
      for (const [bucket, pool, id, field] of this.selectedList?.gameFields || []) {
        if ((bucket === "cards" ? def.basicCards : def.basicRelics).has(id)) continue;
        const current = pool ? notes[bucket][pool] : notes[bucket];
        if (current?.[id]?.[field]) continue;
        const groups = (notes.resets ??= {})[bucket] ??= {};
        const dest = pool ? (groups[pool] ??= {}) : groups;
        (dest[id] ??= {})[field] = true;
      }
      return { notes, counts };
    }

    async gameNotesSnapshot(raw) {
      await this.ensureDefaultMain();
      const main = this.defaultMain;
      if (!main || (main.base && !this.sources[main.base])) throw new Error("无法读取网站默认榜单或底稿，请重试。");
      // 在独立模型中先展开底稿，再应用玩家修改，避免取消升级后又继承底稿标记。
      const copy = new Model({ catalog: this.catalog, sources: this.sources, defaultMain: main, lists: { main } });
      copy.select("list:main");
      copy.lists.game = copy.exportSnapshot();
      copy.select("list:game");
      const stats = copy.importSnapshot(raw, { mode: "merge", gameNotes: true });
      copy.list.fromGame = true;
      // 以实际导出差异为准，排除值等于默认的旧字段、无效条目和快照元数据。
      const { notes } = copy.exportPlayerNotes();
      const fields = [];
      for (const bucket of ["cards", "relics", "relics_by_character"]) {
        const groups = bucket === "relics" ? { "": notes.relics } : notes[bucket];
        for (const [pool, items] of Object.entries(groups))
          for (const [id, entry] of Object.entries(items))
            for (const field of ["tier", "comment", "upgrade"])
              if (entry[field]) fields.push([bucket, pool, id, field]);
      }
      copy.list.gameFields = fields;
      return { snapshot: copy.list, stats };
    }

    parseImportPayload(raw, { keepCancellation = true, gameNotes = false } = {}) {
      const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
      if (!record(raw) || !["cards", "relics", "relics_by_character"].some(k => Object.hasOwn(raw, k))) {
        throw new Error("请选择含有卡牌或遗物数据的榜单 JSON");
      }
      if (Object.hasOwn(raw, "schema_version") && ![1, 2].includes(raw.schema_version)) throw new Error("不支持这个文件版本。");
      if (raw.resets) throw new Error("含恢复指令的文件请在游戏内导入，再用游戏存档新建副本。");
      if (gameNotes) {
        if (Object.keys(raw).some(k => !["schema_version", "updated", "cards", "relics", "relics_by_character"].includes(k)))
          throw new Error("请选择游戏的 notes.json，不能使用网页榜单。");
      }
      const cards = new Map(this.catalog.cards.map(it => [it.id, it.color]));
      const relics = new Map(this.catalog.relics.map(it => [it.id, it.pool]));
      let isPlayerNotes = raw.schema_version === 2 || (!raw.name && !Object.hasOwn(raw, "base") &&
        (raw.schema_version === 1 || Object.hasOwn(raw, "updated")));
      const characters = new Set();
      const stats = { cardCount: 0, relicCount: 0, relicCharCount: 0, ignoredCount: 0, characters: [] };
      const cleaned = { cards: {}, relics: {}, relics_by_character: {} };
      const known = pool => Object.hasOwn(CHARACTER_NAMES, pool);
      function entries(value) {
        if (!record(value)) throw new Error("榜单的卡池和遗物栏必须是对象");
        return Object.entries(value);
      }
      function bucket(source, valid, counter) {
        const result = {};
        for (const [id, value] of entries(source)) {
          if (gameNotes && (!record(value) || Object.hasOwn(value, "rank") ||
              (value.tier != null && !TIERS.includes(value.tier)) ||
              (value.comment != null && typeof value.comment !== "string") ||
              (value.upgrade != null && (counter !== "cardCount" || !["good", "poor", "none"].includes(value.upgrade)))))
            throw new Error("notes.json 中有格式错误的条目：" + id);
          const e = typeof value === "string" ? { tier: value } : value;
          const out = {};
          if (record(e) && (e.upgrade === "none" ||
              ["base_tier", "base_comment", "base_upgrade"].some(key => Object.hasOwn(e, key)))) isPlayerNotes = true;
          if (valid(id) && record(e)) {
            if (keepCancellation && e.upgrade === "none") out.cancelUpgrade = true;
            if (TIERS.includes(e.tier)) out.tier = e.tier;
            if (typeof e.comment === "string" && e.comment.trim()) out.comment = e.comment.trim();
            if (e.upgrade === "good" || e.upgrade === "poor") out.upgrade = e.upgrade;
            if (Number.isFinite(e.rank)) out.rank = e.rank;
          }
          if (Object.keys(out).length) { result[id] = out; stats[counter]++; }
          else stats.ignoredCount++;
        }
        return result;
      }
      for (const [pool, source] of entries(raw.cards === undefined ? {} : raw.cards)) {
        const result = bucket(source, id => cards.get(id) === pool ||
          (known(pool) && cards.get(id) === COLORLESS), "cardCount");
        if (Object.keys(result).length) {
          cleaned.cards[pool] = result;
          if (known(pool)) characters.add(pool);
        }
      }
      cleaned.relics = bucket(raw.relics === undefined ? {} : raw.relics, id => relics.has(id), "relicCount");
      for (const [pool, source] of entries(raw.relics_by_character === undefined ? {} : raw.relics_by_character)) {
        const result = bucket(source, id => known(pool) && relics.has(id), "relicCharCount");
        if (Object.keys(result).length) { cleaned.relics_by_character[pool] = result; characters.add(pool); }
      }
      if (gameNotes && stats.ignoredCount && !stats.cardCount && !stats.relicCount && !stats.relicCharCount)
        throw new Error("文件中没有可识别的评鉴修改，请检查 notes.json。");
      stats.characters = [...characters];
      return { isPlayerNotes, name: typeof raw.name === "string" ? raw.name.trim() : "", cleaned, stats };
    }

    exportSnapshot() {
      const base = this.base || {};
      const list = this.selectedList || {};
      function flatten(tiers = {}, notes = {}, own = {}) {
        const result = {};
        for (const id of new Set([...Object.keys(tiers), ...Object.keys(notes), ...Object.keys(own)])) {
          result[id] = { tier: tiers[id], ...notes[id], ...own[id] };
        }
        return result;
      }
      const cards = {};
      for (const pool of new Set([base.cards, base.card_notes, list.cards].flatMap(v => Object.keys(v || {})))) {
        cards[pool] = flatten(base.cards?.[pool], base.card_notes?.[pool], list.cards?.[pool]);
      }
      const { cleaned } = this.parseImportPayload({
        cards, relics: flatten(base.relics, base.relic_notes, list.relics),
        relics_by_character: list.relics_by_character,
      }, { keepCancellation: false });
      if (!Object.keys(cleaned.relics_by_character).length) delete cleaned.relics_by_character;
      return { schema_version: 1, name: this.selName(), base: null,
        ...(list.fromGame ? { fromGame: true } : {}),
        ...(list.complete || list.fromGame || this.base || this.selId === "main" ? { complete: true } : {}),
        ...(list.cancelled ? { cancelled: JSON.parse(JSON.stringify(list.cancelled)) } : {}),
        ...(list.gameFields ? { gameFields: list.gameFields.map(row => [...row]) } : {}),
        created: list.created || new Date().toLocaleDateString("sv-SE"), ...cleaned };
    }

    importSnapshot(raw, { mode = "replace", character = this.character, gameNotes = false } = {}) {
      if (!this.editable) throw new Error("请选择自建榜单");
      const { cleaned, stats } = this.parseImportPayload(raw, { keepCancellation: mode === "merge", gameNotes });
      if (!gameNotes && !stats.cardCount && !stats.relicCount && !stats.relicCharCount)
        throw new Error("没有有效条目，不能导入。");
      if (mode === "character" && !stats.characters.includes(character)) throw new Error("文件中没有该角色的数据。");
      const list = this.list;
      list.cards ??= {};
      list.relics ??= {};
      if (mode === "replace") {
        delete list.gameFields;
        delete list.complete;
        delete list.cancelled;
        if (raw.complete === true) list.complete = true;
        for (const [pool, cards] of Object.entries(cleaned.cards)) {
          const ids = raw.cancelled?.[pool];
          if (Array.isArray(ids)) (list.cancelled ??= {})[pool] = ids.filter(id => typeof id === "string" && Object.hasOwn(cards, id));
        }
        delete list.fromGame;
        if (raw.fromGame === true) list.fromGame = true;
        if (Array.isArray(raw.gameFields)) list.gameFields = raw.gameFields.filter(row => {
          if (!Array.isArray(row) || row.length !== 4 || !row.every(v => typeof v === "string")) return false;
          const [bucket, pool, id, field] = row;
          if (!["tier", "comment"].includes(field) && !(bucket === "cards" && field === "upgrade")) return false;
          if (bucket === "cards") return this.catalog.cards.some(c => c.id === id &&
            (c.color === pool || (c.color === COLORLESS && Object.hasOwn(CHARACTER_NAMES, pool))));
          return ((bucket === "relics" && !pool) || (bucket === "relics_by_character" && Object.hasOwn(CHARACTER_NAMES, pool)))
            && this.catalog.relics.some(r => r.id === id);
        });
        list.base = null;
        Object.assign(list, cleaned);
      } else if (mode === "merge") {
        function merge(target, source) {
          for (const [id, incoming] of Object.entries(source)) {
            const { cancelUpgrade, ...fields } = incoming;
            const entry = { ...target[id], ...fields };
            if (cancelUpgrade) delete entry.upgrade;
            if (Object.keys(entry).length) target[id] = entry;
            else delete target[id];
          }
        }
        merge(list.relics, cleaned.relics);
        // 旧版通用层兼作猎人视角，先补通用修改，再让已有专属字段覆盖。
        if (gameNotes && raw.schema_version !== 2 && stats.relicCount)
          merge((list.relics_by_character ??= {}).silent ??= {}, cleaned.relics);
        for (const key of ["cards", "relics_by_character"]) {
          for (const [pool, source] of Object.entries(cleaned[key])) {
            const pools = list[key] ??= {};
            merge(pools[pool] ??= {}, source);
            if (!Object.keys(pools[pool]).length) delete pools[pool];
          }
        }
      } else if (mode === "character") {
        if (!Object.hasOwn(CHARACTER_NAMES, character)) throw new Error("请选择有效角色");
        const replacePool = (target, source) => {
          if (source[character]) target[character] = source[character];
        };
        replacePool(list.cards, cleaned.cards);
        replacePool(list.relics_by_character ??= {}, cleaned.relics_by_character);
      } else if (mode === "fill") {
        function fill(target, source, tiers = {}, notes = {}) {
          for (const [id, incoming] of Object.entries(source)) {
            const own = target[id] || {};
            const patch = {};
            if (!own.tier && !tiers[id]) {
              if (incoming.tier) patch.tier = incoming.tier;
              if (own.rank == null && incoming.rank != null) patch.rank = incoming.rank;
            }
            const inherited = notes[id] || {};
            if (!(own.comment || inherited.comment) && incoming.comment) patch.comment = incoming.comment;
            if ((own.upgrade || inherited.upgrade) !== "good" && incoming.upgrade) patch.upgrade = incoming.upgrade;
            if (Object.keys(patch).length) target[id] = { ...own, ...patch };
          }
        }
        for (const [pool, source] of Object.entries(cleaned.cards)) {
          const target = list.cards[pool] || {};
          fill(target, source, this.base?.cards?.[pool], this.base?.card_notes?.[pool]);
          if (Object.keys(target).length) list.cards[pool] = target;
        }
        fill(list.relics, cleaned.relics, this.base?.relics, this.base?.relic_notes);
        for (const [pool, source] of Object.entries(cleaned.relics_by_character)) {
          const target = (list.relics_by_character ??= {})[pool] ??= {};
          fill(target, source);
          for (const [id, entry] of Object.entries(source)) {
            if (entry.rank != null && target[id]?.rank == null) (target[id] ??= {}).rank = entry.rank;
          }
        }
      } else throw new Error("未知的导入策略");
      if (!Object.keys(list.relics_by_character || {}).length) delete list.relics_by_character;
      return stats;
    }

    // 用临时模型执行与确认时相同的策略，按展开底稿后的条目统计。
    previewImport(raw, mode, character) {
      const list = mode === "copy" ? { name: typeof raw.name === "string" && raw.name.trim() || "导入榜单" } : JSON.parse(JSON.stringify(this.list));
      const temp = new Model({ catalog: this.catalog, sources: this.sources, lists: { temp: list } });
      temp.select("list:temp");
      function rows(snapshot) {
        const map = new Map();
        for (const bucket of ["cards", "relics", "relics_by_character"]) {
          const groups = bucket === "relics" ? { "": snapshot.relics } : snapshot[bucket];
          for (const [pool, entries] of Object.entries(groups || {}))
            for (const [id, e] of Object.entries(entries)) map.set([bucket, pool, id].join("/"), JSON.stringify(e));
        }
        return map;
      }
      const before = rows(temp.exportSnapshot());
      temp.importSnapshot(raw, { mode: mode === "copy" ? "replace" : mode, character });
      const after = rows(temp.exportSnapshot());
      let added = 0, changed = 0, removed = 0;
      for (const [key, value] of after) {
        if (!before.has(key)) added++;
        else if (value !== before.get(key)) changed++;
      }
      for (const key of before.keys()) if (!after.has(key)) removed++;
      return { list, added, changed, removed };
    }

    restoreField(id, field) {
      const def = this.buildDefaultRatings();
      const pool = this.kind === "cards" ? this.cardKey(id) : this.relicView;
      const bucket = this.kind === "cards" ? "cards" : pool ? "relics_by_character" : "relics";
      const preset = pool ? def[bucket][pool] : def[bucket];
      this.update(id, { [field]: preset?.[id]?.[field] || "" });
      const fields = this.list.gameFields ??= [];
      const row = [bucket, pool, id, field];
      if (!fields.some(r => r.every((v, i) => v === row[i]))) fields.push(row);
    }

    /// 快速分档：只写评级，不碰名次、评论和升级判断
    assign(id, tier) { this.update(id, { tier }); }

    /// 待分池：还没评级的条目（评级是 ?）。scopeFn 用来套用范围筛选（卡池、稀有度、类型、搜索），
    /// 不受顶部「全部 / 已改动 / 未评级」这类视图筛选影响
    poolItems(scopeFn = () => true) {
      return this.items().filter((it) => scopeFn(it) && this.tier(it.id) === "?");
    }

    update(id, patch) {
      if (this.published) {
        let stamp = Date.now();
        while (Object.hasOwn(this.lists, "personal-" + stamp)) stamp++;
        const key = "personal-" + stamp;
        this.lists[key] = { ...this.exportSnapshot(), name: "我的评鉴" };
        this.select("list:" + key);
        this.onFork?.();
      }
      if (!this.editable) return;
      const bucket = this.bucket(true, id);
      const e = { ...(bucket[id] ?? {}), ...patch };
      if (this.kind === "cards" && Object.hasOwn(patch, "upgrade")) {
        const pool = this.cardKey(id);
        const ids = new Set(this.list.cancelled?.[pool]);
        if (patch.upgrade === "none") {
          ids.add(id);
          delete e.upgrade;
        } else ids.delete(id);
        if (ids.size) (this.list.cancelled ??= {})[pool] = [...ids];
        else if (this.list.cancelled) delete this.list.cancelled[pool];
      }
      // 清掉角色修改时，先回到该角色的默认字段，再按需继承通用层。
      if (this.relicView && this.list.fromGame) {
        for (const field of ["tier", "comment"]) {
          if (Object.hasOwn(patch, field) && !patch[field] &&
              this.list.gameFields?.some(([k, p, i, f]) => k === "relics_by_character" && p === this.relicView && i === id && f === field))
            e[field] = this.defaultMain?.relics_by_character?.[this.relicView]?.[id]?.[field];
        }
      }
      if (!e.tier) delete e.tier;
      if (!e.comment) delete e.comment;
      if (!e.upgrade) delete e.upgrade;
      if (Object.keys(e).length) bucket[id] = e;
      else delete bucket[id];
      if (this.kind === "cards" && !Object.keys(bucket).length) delete this.list.cards[this.cardKey(id)];
      // 专属梯度清空了就把这个角色整个去掉，没有专属数据的角色在游戏里自然退回通用
      const view = this.relicView;
      if (view && !Object.keys(bucket).length) {
        delete this.list.relics_by_character[view];
        if (!Object.keys(this.list.relics_by_character).length) delete this.list.relics_by_character;
      }
    }

    /// 某个角色在本榜单里有多少条专属遗物梯度（下拉框上显示，方便看出哪些角色已经有数据）
    relicViewCount(character) { return Object.keys(this.selectedList?.relics_by_character?.[character] ?? {}).length; }

    // 条目
    characters() {
      return [...new Set(this.catalog.cards.map((c) => c.color))].filter((c) => c && c !== COLORLESS && !SPECIAL.includes(c));
    }
    items() {
      return this.kind === "cards"
        ? this.catalog.cards.filter((c) => c.color === this.character || c.color === COLORLESS || SPECIAL.includes(c.color))
        : this.catalog.relics.filter((r) => r.pool === "shared" || r.pool === this.character);
    }
    static displayName(item) { return item.name_zh || item.name_en || item.id; }
    static byOrder(a, b) {
      return (a.order ?? 1e9) - (b.order ?? 1e9) || Model.displayName(a).localeCompare(Model.displayName(b), "zh-CN");
    }
    /// 玩家手工拖出来的档内名次；没拖过就是 null
    rank(id) { const r = this.entry(id)?.rank; return typeof r === "number" ? r : null; }

    grouped(filterFn = () => true) {
      const groups = Object.fromEntries(ROWS.map((t) => [t, []]));
      for (const it of this.items()) if (filterFn(it)) groups[this.tier(it.id)].push(it);
      // 拖过的排在前面且按名次，没拖过的按图鉴顺序跟在后面
      for (const t of ROWS) {
        groups[t].sort((a, b) => {
          const ra = this.rank(a.id), rb = this.rank(b.id);
          if (ra !== null && rb !== null) return ra - rb;
          if (ra !== null) return -1;
          if (rb !== null) return 1;
          return Model.byOrder(a, b);
        });
      }
      return groups;
    }

    async saveList() {
      const id = this.selId;
      const { version } = await backend.saveList(id, this.list, this.versions?.[id] ?? "");
      if (version !== undefined) (this.versions ??= {})[id] = version;
    }
  }

  return { isVolatileBackend, encodeShareData, decodeShareData, readHashData, setupShareDialog, longShareUrl, tidyComment, fnv1a, TIERS, ROWS, CHARACTER_NAMES, POOL_NAMES, backend, loadImage, loadJson, loadAll, loadPref, savePref, escapeHtml, formatDesc, tierColor, Model };
})();
