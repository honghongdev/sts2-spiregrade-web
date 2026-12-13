// 尖塔评鉴 · 评级编辑页

const { TIERS, CHARACTER_NAMES, POOL_NAMES, escapeHtml, formatDesc, tierColor, Model } = SG;
const COMMENT_LIMIT = 60;  // 评论就是一两句话，超了会提示

let m = null; // 数据模型
const ui = {
  poolWidth: Number(SG.loadPref("poolWidth", "560")),
  search: "",
  filter: "all",
  selectedId: null,
  view: SG.loadPref("view", "image"),
  // 被取消勾选的范围（卡池 / 稀有度 / 类型）。存「关掉的」而不是「开着的」，
  // 这样游戏以后加了新类型，默认是显示而不是凭空消失。
  off: new Set(SG.loadPref("off2", "pool:colorless,pool:special,card-rarity:先古").split(",").filter(Boolean)),
};

function saveOff() { SG.savePref("off2", [...ui.off].join(",")); }

/// 条目归到哪个卡池勾选项下
function poolKey(item) {
  if (m.kind === "cards") {
    if (item.color === "colorless") return "pool:colorless";
    return m.isSpecial(item) ? "pool:special" : "pool:character";
  }
  return item.pool === "shared" ? "pool:shared" : "pool:character";
}

const $ = (sel) => document.querySelector(sel);

// ---------- 筛选 ----------

/// 范围筛选：搜索 + 卡池 / 稀有度 / 类型勾选。待分池只用这一层
function matchesScope(item) {
  const q = ui.search.trim().toLowerCase();
  if (q && ![item.id, item.name_en, item.name_zh].some((s) => s && s.toLowerCase().includes(q))) return false;
  if (ui.off.has(poolKey(item))) return false;
  if (m.kind === "cards" && item.rarity_zh === "先古") {
    if (ui.off.has("card-rarity:先古")) return false;
  } else if (ui.off.has("rarity:" + item.rarity_zh)) return false;
  if (m.kind === "cards" && item.type_zh && ui.off.has("type:" + item.type_zh)) return false;
  return true;
}

function filteredGroups() {
  const changes = ui.filter === "diff" && m.defaultMain ? m.exportPlayerNotes().notes : null;
  return m.grouped(item => matchesFilter(item, changes));
}

function matchesFilter(item, changes) {
  if (!matchesScope(item)) return false;
  const e = m.entry(item.id);
  switch (ui.filter) {
    case "diff":
      if (!changes) return false;
      if (m.kind === "cards") return !!changes.cards[m.cardKey(item.id)]?.[item.id];
      if (!m.relicView) return !!changes.relics[item.id];
      if (changes.relics_by_character[m.relicView]?.[item.id]) return true;
      return ["tier", "comment"].some(field => changes.relics[item.id]?.[field] &&
        !m.defaultMain.relics_by_character?.[m.relicView]?.[item.id]?.[field]);
    case "unrated": return m.tier(item.id) === "?";
    case "nocomment": return !m.comment(item.id);
    case "nospecific": return !!m.relicView && !e?.comment;
    default: return true;
  }
}

// ---------- 修改与保存 ----------

let saveTimer = null;
let pendingSave = Promise.resolve(true);
function scheduleSave() {
  setStatus("未保存…", "");
  clearTimeout(saveTimer);
  const key = m.sel;
  saveTimer = setTimeout(() => { saveTimer = null; save(key); }, 400);
}

function save(key) {
  pendingSave = pendingSave.then(() => persistList(key));
  return pendingSave;
}

async function saveWithConflictChoice(target) {
  const id = target.selId;
  for (;;) {
    try { await target.saveList(); return; }
    catch (error) {
      if (!error.conflict || SG.backend.mode !== "browser" || !Object.hasOwn(target.versions, id)) throw error;
      const dialog = $("#conflict-dialog");
      dialog.returnValue = "";
      const choice = new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true }));
      dialog.showModal();
      const action = await choice;
      if (action === "reload") {
        clearTimeout(saveTimer);
        saveTimer = null;
        location.reload();
      }
      if (action !== "overwrite") throw error;
      target.versions[id] = error.serverRev;
    }
  }
}

async function persistList(key) {
  if (key !== m.sel) return; // 已切换到别的榜单（切换前会先保存）
  setStatus("保存中…", "");
  try {
    await saveWithConflictChoice(m);
    setStatus(`已保存 ${new Date().toLocaleTimeString()}`, "ok");
    return true;
  } catch (e) {
    setStatus(`保存失败：${e.message}`, "err");
    // 冲突说明文件被别处改过，继续改只会越积越多，直接提示重新载入
    if (e.conflict && SG.backend.mode === "local" && !$("#new-dialog").open) alert(`${e.message}\n\n点击确定后页面会重新载入。`), location.reload();
    return false;
  }
}

async function flushSave() {
  if (!saveTimer) return pendingSave;
  clearTimeout(saveTimer);
  saveTimer = null;
  return save(m.sel);
}

function setStatus(text, cls) {
  const el = $("#save-status");
  el.textContent = text;
  el.className = `save-status ${cls}`;
}

function setTier(id, tier) {
  if (!m.canEdit) return;
  m.update(id, { tier });
  scheduleSave();
  render();
}

// ---------- 渲染 ----------

function render() {
  renderHeader();
  renderFilters();
  renderBoard();
  renderPool();
  renderPanel();
}

function renderHeader() {
  let line = m.selType === "share" ? `分享榜单：${m.selName()} · 只读`
    : m.selType !== "list" ? ""
    : m.published ? "默认榜单 · 只读，编辑时自动创建个人副本"
    : m.selId === "main" ? "默认榜单 · 作者审定"
    : `自建榜单：${m.selName()}${m.list.fromGame ? " · 游戏内评鉴副本" : m.base ? " · 基于默认榜单" : ""}`;
  if (m.kind === "relics") line += m.relicView ? ` · ${characterName(m.relicView)}专属梯度` : " · 通用梯度";
  renderRelicView();
  $("#filter-specific").hidden = !m.relicView;
  if (!m.relicView && ui.filter === "nospecific") $("#filter").value = ui.filter = "all";
  $("#filter-diff").disabled = !m.defaultMain;
  $("#source-line").textContent = line;
  const banner = $("#readonly-banner"); if (banner) banner.hidden = m.selType !== "source";
  $("#share-banner").hidden = m.selType !== "share";
  const del = $("#delete-list"); if (del) del.hidden = !m.editable;
  const link = $("#view-link"); if (link) link.href = m.pageLink("view.html", location.hash);
}

const characterName = (c) => CHARACTER_NAMES[c] ?? c;

/// 遗物页的「某角色专属梯度 / 通用梯度」切换。选项跟着角色下拉框变，并标出这个角色已有几条专属数据。
/// 所有角色都能在自己的专属梯度和通用底稿之间切换。
function renderRelicView() {
  const sel = $("#relic-view");
  if (!sel) return;
  sel.hidden = m.kind !== "relics" || !m.selectedList;
  if (sel.hidden) return;
  sel.disabled = false;
  const n = m.relicViewCount(m.character);
  sel.innerHTML =
    `<option value="1">${characterName(m.character)}专属梯度${n ? `（${n}，其余跟随通用）` : "（暂无，全部跟随通用）"}</option>` +
    `<option value="">通用梯度</option>`;
  sel.value = m.relicByCharacter ? "1" : "";
}

function renderBoard() {
  const groups = filteredGroups();
  const board = $("#board");
  board.className = `board view-${ui.view} kind-${m.kind}`;
  board.innerHTML = "";
  for (const t of TIERS) {
    const row = document.createElement("div");
    row.className = "row";
    row.dataset.tier = t;
    row.innerHTML = `<div class="row-label" style="--tier:${tierColor(t)}">${t}<small>${groups[t].length}</small></div><div class="items"></div>`;
    const box = row.querySelector(".items");
    for (const it of groups[t]) box.appendChild(ui.view === "image" ? makeTile(it) : makeChip(it));

    if (m.canEdit) {
      row.addEventListener("dragover", (e) => { e.preventDefault(); row.classList.add("drop"); });
      row.addEventListener("dragleave", () => row.classList.remove("drop"));
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        row.classList.remove("drop");
        const id = e.dataTransfer.getData("text/plain");
        if (!id) return;
        dropInto(id, t, box, e.clientX, e.clientY);
      });
    }
    board.appendChild(row);
  }
}

/// 右侧待分池。不受顶部「全部 / 已改动 / 未评级」下拉影响
function renderPool() {
  const pool = $("#pool");
  const head = $("#pool-head");
  const box = $("#pool-items");
  if (!m.canEdit) {
    head.textContent = "先新建或切换到自建榜单";
    box.innerHTML = "";
    return;
  }
  const total = m.items().filter(matchesScope).length;
  const items = m.poolItems(matchesScope);
  const done = items.length ? "" : " · 全部完成";
  head.innerHTML = `待分池 <b>${items.length}</b> / 共 ${total} 张${done}`;
  // 复用榜单的 view-* / kind-* 样式（tile 的尺寸和卡图大小）
  pool.classList.toggle("view-image", ui.view === "image");
  pool.classList.toggle("view-text", ui.view === "text");
  pool.classList.toggle("kind-cards", m.kind === "cards");
  pool.classList.toggle("kind-relics", m.kind === "relics");
  box.innerHTML = "";
  for (const it of items) box.appendChild(ui.view === "image" ? makeTile(it) : makeChip(it));
}

/// 拖进某一档：先定评级，再按落点重排这一档的顺序。
function dropInto(id, tier, box, x, y) {
  // 从池子或别的档拖进来只换档：不写名次，追加到行尾（按图鉴顺序）。
  // 同一行内拖动才继续往下排序。
  if (m.tier(id) !== tier) {
    setTier(id, tier);
    return;
  }

  // 落点右边的第一个条目，拖动的那个就插在它前面；没有就排到末尾
  const sibs = [...box.children].filter((el) => el.dataset.id && el.dataset.id !== id);
  const before = sibs.find((el) => {
    const r = el.getBoundingClientRect();
    return y < r.bottom && x < r.left + r.width / 2;
  });
  const ids = sibs.map((el) => el.dataset.id);
  ids.splice(before ? ids.indexOf(before.dataset.id) : ids.length, 0, id);

  // 整行重新编号。只改名次，不碰评级/评论
  ids.forEach((cid, i) => m.update(cid, { rank: i }));
  setTier(id, tier);   // setTier 内部会存盘并重绘
}

let hoverTimer;
function hideHoverPreview() {
  clearTimeout(hoverTimer);
  const preview = $("#hover-preview");
  preview.hidden = true;
  preview.replaceChildren();
}

function showHoverPreview(el, it) {
  if (!el.isConnected) return;
  const preview = $("#hover-preview");
  function addColumn(local, cdn, label) {
    const col = document.createElement("div");
    col.className = "pv-col";
    const img = document.createElement("img");
    img.alt = Model.displayName(it);
    const cap = document.createElement("span");
    cap.className = "cap";
    cap.textContent = label;
    col.append(img, cap);
    preview.append(col);
    SG.loadImage(img, local, cdn);
  }
  const upgraded = it.image_upg || it.image_upg_src;
  addColumn(it.image, it.image_src, upgraded ? "当前" : "当前 · 无升级图");
  if (upgraded) addColumn(it.image_upg, it.image_upg_src, "升级后");

  preview.style.left = "0px";
  preview.style.top = "0px";
  preview.hidden = false;
  const rect = el.getBoundingClientRect();
  const { width, height } = preview.getBoundingClientRect();
  const viewport = document.documentElement;
  const right = rect.right + 12;
  const left = right + width <= viewport.clientWidth ? right : rect.left - width - 12;
  preview.style.left = Math.max(0, Math.min(left, viewport.clientWidth - width)) + "px";
  preview.style.top = Math.max(0, Math.min(rect.top, viewport.clientHeight - height)) + "px";
}

function selectItem(id) {
  hideHoverPreview();
  ui.selectedId = id;
  document.querySelectorAll("[data-id]").forEach((el) =>
    el.classList.toggle("selected", el.dataset.id === id));
  renderPanel();
}

function bindItem(el, it) {
  el.dataset.id = it.id;
  el.draggable = m.canEdit;
  el.title = `${Model.displayName(it)}（${it.id}）`;
  if (m.kind === "cards") {
    el.addEventListener("mouseenter", () => {
      if (!window.matchMedia("(hover: hover)").matches) return;
      hideHoverPreview();
      hoverTimer = setTimeout(() => showHoverPreview(el, it), 250);
    });
    el.addEventListener("mouseleave", hideHoverPreview);
  }
  el.addEventListener("click", () => selectItem(ui.selectedId === it.id ? null : it.id));
  el.addEventListener("dragstart", (e) => {
    hideHoverPreview();
    e.dataTransfer.setData("text/plain", it.id);
    el.classList.add("dragging");
  });
  el.addEventListener("dragend", () => el.classList.remove("dragging"));
}

function makeTile(it) {
  const tile = document.createElement("div");
  tile.className = "tile" + (it.id === ui.selectedId ? " selected" : "");
  const own = m.base && !!m.entry(it.id)?.tier;
  tile.innerHTML =
    `<div class="art"><img alt="" loading="lazy" draggable="false"></div>` +
    `<span class="name">${escapeHtml(Model.displayName(it))}</span>` +
    (own ? `<span class="mark" title="本榜单已改动"></span>` : "");
  const img = tile.querySelector("img");
  img.alt = Model.displayName(it);
  SG.loadImage(img, it.image, it.image_src);
  bindItem(tile, it);
  return tile;
}

function makeChip(it) {
  const chip = document.createElement("span");
  chip.className = "chip" + (it.id === ui.selectedId ? " selected" : "");
  const own = m.base && !!m.entry(it.id)?.tier;
  // 费用是看牌时最先要的信息，放在名字前面；遗物没有费用
  const cost = m.kind === "cards" && it.cost !== undefined && it.cost !== ""
    ? `<span class="cost">${escapeHtml(it.cost)}</span>` : "";
  chip.innerHTML =
    (own ? `<span class="dot-mark" title="本榜单已改动"></span>` : "") +
    cost + escapeHtml(Model.displayName(it));
  bindItem(chip, it);
  return chip;
}

/// 范围勾选：卡池、稀有度、类型。选项按当前名录里实际出现的值生成。
function renderFilters() {
  const items = m.items();
  const groups = [];

  const pools = m.kind === "cards"
    ? [["pool:character", CHARACTER_NAMES[m.character] ?? m.character], ["pool:colorless", POOL_NAMES.colorless], ["pool:special", POOL_NAMES.special]]
    : [["pool:shared", POOL_NAMES.shared], ["pool:character", `${CHARACTER_NAMES[m.character] ?? m.character}专属`]];
  groups.push(["卡池", pools.filter(([k]) => items.some((it) => poolKey(it) === k))]);

  const uniq = (field) => [...new Set(items.map((it) => it[field]).filter(Boolean))];
  const rarities = uniq("rarity_zh")
    .filter((v) => m.kind !== "cards" || !["先古", "事件", "任务"].includes(v))
    .map((v) => ["rarity:" + v, v]);
  if (m.kind === "cards") rarities.push(["card-rarity:先古", "先古卡"]);
  groups.push(["稀有度", rarities]);
  if (m.kind === "cards") groups.push(["类型", uniq("type_zh").map((v) => ["type:" + v, v])]);

  const shown = groups.filter(([, opts]) => opts.length > 1);

  $("#filter-toggle").classList.toggle("on", shown.some(([, opts]) => opts.some(([key]) => ui.off.has(key))));
  $("#filter-groups").innerHTML = shown
    .map(([label, opts]) => {
      return `<div class="fgroup"><span class="flabel">${label}</span>` +
        opts.map(([key, text]) =>
          `<label class="fbox${ui.off.has(key) ? "" : " on"}"><input type="checkbox" data-key="${escapeHtml(key)}"` +
          `${ui.off.has(key) ? "" : " checked"}>${escapeHtml(text)}</label>`).join("") +
        "</div>";
    })
    .join("");

  const refresh = () => { saveOff(); renderBoard(); renderPool(); renderFilters(); };

  $("#filters").querySelectorAll("input[data-key]").forEach((box) =>
    box.addEventListener("change", () => {
      box.checked ? ui.off.delete(box.dataset.key) : ui.off.add(box.dataset.key);
      refresh();
    }));

}

// 升级后那一段。有些卡升级只改费用不改描述，这种也要说清楚，
// 否则玩家看到一片空白会以为是数据缺了。
function upgradeBlock(item) {
  if (m.kind !== "cards") return "";
  const costChanged = item.cost_upg !== undefined && item.cost_upg !== null && item.cost_upg !== "";
  if (!item.description_upg_zh && !costChanged) {
    return `<div class="effect"><span class="elabel">升级后</span><p class="desc dim">效果和费用都不变</p></div>`;
  }
  const costLine = costChanged
    ? `<p class="desc"><span class="kw">费用 ${escapeHtml(item.cost)} → ${escapeHtml(item.cost_upg)}</span></p>` : "";
  const descLine = item.description_upg_zh ? `<p class="desc">${formatDesc(item.description_upg_zh)}</p>` : "";
  return `<div class="effect upg"><span class="elabel">升级后</span>${costLine}${descLine}</div>`;
}

function renderPanel() {
  const panel = $("#panel");
  const item = ui.selectedId && m.items().find((it) => it.id === ui.selectedId);
  if (!item) {
    panel.classList.remove("open");
    panel.replaceChildren();
    return;
  }
  panel.classList.add("open");
  const e = m.entry(item.id) ?? {};
  const b = m.baseTier(item.id);
  const kindTag = m.kind === "cards"
    ? [item.color === "colorless" ? POOL_NAMES.colorless : m.isSpecial(item) ? POOL_NAMES.special : null, item.rarity_zh, item.type_zh]
    : [item.pool === "shared" ? POOL_NAMES.shared : `${CHARACTER_NAMES[item.pool] ?? item.pool}专属`, item.rarity_zh];
  const dis = m.canEdit ? "" : "disabled";

  if (m.kind === "cards" && item.cost !== undefined && item.cost !== "") kindTag.unshift(`${item.cost} 费`);
  const meta = [item.name_en, item.id].filter(Boolean).join(" · ");

  // 没有卡图（卡图不随 mod 分发），所以效果文字就是这里的主角：
  // 「当前」永远显示，「升级后」只在确实有变化时显示。
  let html = `
    <button type="button" class="ghost-btn" id="panel-close">关闭</button>
    <h2>${escapeHtml(Model.displayName(item))}</h2>
    <div class="meta">${escapeHtml(meta)}</div>
    <div class="badges">${kindTag.filter(Boolean).map((t) => `<span class="badge">${escapeHtml(t)}</span>`).join("")}</div>
    ${item.description_zh ? `<div class="effect"><span class="elabel">当前</span><p class="desc">${formatDesc(item.description_zh)}</p></div>` : ""}
    ${upgradeBlock(item)}`;

  // 角色专属遗物梯度的「底下一层」是通用梯度，不是原始榜单
  const view = m.relicView;
  if (m.base || view) {
    const baseLabel = view ? "通用梯度评级" : m.canEdit ? `原榜单评级（${escapeHtml(m.baseName())}）` : "评级";
    html += `
    <div class="field">
      <span class="label">${baseLabel}</span>
      <b style="color:${tierColor(b ?? "?")}">${b ?? "无"}</b>
    </div>`;
  }

  if (m.canEdit) {
    const follow = view ? "跟随通用梯度" : "跟随原榜单";
    const hint = e.tier ? "" : (m.base || view) ? `<em>未改动，${follow}</em>` : "<em>未评级</em>";
    html += `
    <div class="field">
      <span class="label">${view ? `${characterName(view)}专属评级` : "本榜单评级"} ${hint}</span>
      <div class="tier-buttons">
        ${TIERS.map((t) => `<button class="tier-btn${e.tier === t ? " on" : ""}" data-tier="${t}" style="background:${tierColor(t)}">${t}</button>`).join("")}
        <button class="reset-btn" id="reset" ${e.tier ? "" : "disabled"}>${(m.base || view) ? follow : "清除"}</button>
      </div>
    </div>`;
  }

  // 升级判断只对卡牌有意义，遗物不能升级
  if (m.kind === "cards" && m.canEdit) {
    html += `
    <div class="field">
      <span class="label">升级判断 <em>篝火前最需要的提示</em></span>
      <div class="tag-group"><button class="tag${e.upgrade === "good" ? " on" : ""}" data-upgrade="good" aria-pressed="${e.upgrade === "good"}">${e.upgrade === "good" ? "✦ 已推荐 · 点击取消推荐" : "✦ 推荐升级"}</button></div>
    </div>`;
  }

  // 玩家没写过自己的评论时，拿 mod 预设当底稿，方便在它基础上改，而不是对着空白框发愣
  const preset = m.baseEntry(item.id).comment ?? "";
  const usingPreset = !e.comment && !!preset;
  html += `
    <div class="field">
      <label for="comment">评论 ${usingPreset ? `<em>以下是${view ? "通用梯度的" : "预设"}内容，改了才算${view ? `${characterName(view)}专属` : "你自己"}的</em>` : "<em>玩家可在游戏内改写</em>"}</label>
      <textarea id="comment" placeholder="一两句话：这张卡怎么用、什么时候拿" ${dis}>${escapeHtml(e.comment ?? preset)}</textarea>
      <div class="count" id="count"></div>
    </div>`;
  if (m.canEdit && m.defaultMain) {
    html += `<div class="field"><span class="label">恢复 MOD 默认（导回游戏时也清除该项修改）</span>
      <div class="tag-group"><button class="tag" data-default="tier">评级</button>
      <button class="tag" data-default="comment">点评</button>
      ${m.kind === "cards" ? '<button class="tag" data-default="upgrade">升级跟随默认</button>' : ""}</div></div>`;
  }
  panel.innerHTML = html;
  panel.querySelectorAll("[data-default]").forEach(btn => btn.addEventListener("click", () => {
    m.restoreField(item.id, btn.dataset.default);
    scheduleSave();
    render();
  }));
  panel.querySelector("#panel-close").addEventListener("click", () => selectItem(null));
  if (!m.canEdit) return;

  panel.querySelectorAll(".tier-btn").forEach((btn) =>
    btn.addEventListener("click", () => setTier(item.id, e.tier === btn.dataset.tier ? null : btn.dataset.tier)));
  panel.querySelector("#reset")?.addEventListener("click", () => setTier(item.id, null));
  // 再点一次当前选项即取消，回到「未标注」
  panel.querySelector("[data-upgrade]")?.addEventListener("click", () => {
    m.update(item.id, { upgrade: e.upgrade === "good" ? "none" : "good" });
    scheduleSave();
    render();
  });

  const ta = panel.querySelector("#comment");
  const updateCount = () => {
    const n = [...ta.value].length;
    const el = panel.querySelector("#count");
    el.textContent = `${n} / ${COMMENT_LIMIT}`;
    el.className = "count" + (n > COMMENT_LIMIT ? " over" : "");
  };
  updateCount();
  ta.addEventListener("input", () => {
    // 和预设一模一样就别存了，留着跟随预设——否则一打开详情栏就把预设复制进玩家层
    const v = ta.value.trim() && ta.value !== preset ? ta.value : "";
    m.update(item.id, { comment: v });
    scheduleSave();
    updateCount();
    renderBoard();
  });
}

// ---------- 榜单管理 ----------

function renderListOptions() {
  const opts = m.options();
  const option = (o) => `<option value="${escapeHtml(o.key)}">${escapeHtml(o.name)}</option>`;
  const group = (list, label) => list.length
    ? `<optgroup label="${label}">${list.map(option).join("")}</optgroup>`
    : "";
  const lists = opts.filter((o) => o.type === "list");
  const main = lists.filter((o) => o.id === "main");
  const rest = lists.filter((o) => o.id !== "main");
  $("#list").innerHTML = group(opts.filter((o) => o.type === "share"), "分享榜单")
    + group(main, "默认榜单") + group(rest, "自建榜单");
  $("#list").value = m.sel;
}

function rememberList() {
  SG.savePref("list", m.sel);
  if (typeof history !== "undefined" && location.search && m.selType === "list")
    history.replaceState(null, "", m.pageLink(location.pathname));
}

async function switchList(key) {
  if (await flushSave() === false) { renderListOptions(); return; }
  m.select(key);
  rememberList();
  ui.selectedId = null;
  renderListOptions();
  render();
}

const counts = s => `卡牌 ${s.cardCount} 条，通用遗物 ${s.relicCount} 条，角色专属遗物 ${s.relicCharCount} 条，忽略未知或无效条目 ${s.ignoredCount} 条`;

function setupNewDialog() {
  const dlg = $("#new-dialog"), name = $("#new-name"), base = $("#new-base");
  const file = $("#new-file"), confirm = $("#new-confirm"), cancel = $("#new-cancel");
  const summary = $("#new-summary"), paths = $("#new-paths");
  paths.append($("#apply-dialog dl").cloneNode(true));
  let snapshot, generation = 0, busy = false;

  function refresh() {
    confirm.disabled = busy || !name.value.trim() || (base.value === "game" && !snapshot);
  }
  function message(text, error = false) {
    summary.textContent = text;
    summary.classList.toggle("err", error);
    refresh();
  }
  function resetStart() {
    generation++;
    snapshot = null;
    file.value = "";
    paths.open = false;
    $("#new-game").hidden = base.value !== "game";
    $("#new-hint").textContent = base.value === "game"
      ? "把文件中的修改合并到网站默认榜，只复制这一次，不会自动同步。没在游戏里改过，可直接复制默认榜单。"
      : base.value ? "复制现有评级，之后和原榜单各自独立。"
        : "新榜单从零开始，所有卡牌和遗物都需要你自己评级。";
    message("");
  }
  $("#new-list").addEventListener("click", () => {
    base.replaceChildren(new Option("空白（全部从 ? 开始）", ""));
    for (const option of m.options()) {
      if (option.type !== "list") continue;
      const label = option.id === "main" ? "默认榜单" : option.name;
      base.add(new Option(`复制「${label}」的当前评级`, option.key));
    }
    base.add(new Option("当前正在使用（游戏内评鉴）", "game"));
    base.value = m.canEdit ? m.sel : "";
    name.value = "";
    resetStart();
    dlg.showModal();
  });
  base.addEventListener("change", resetStart);
  name.addEventListener("input", refresh);
  cancel.addEventListener("click", () => { if (!busy) dlg.close(); });
  dlg.addEventListener("cancel", e => { if (busy) e.preventDefault(); });
  dlg.addEventListener("close", () => { if (!dlg.open) resetStart(); });
  file.addEventListener("change", async () => {
    const token = ++generation, selected = file.files[0];
    snapshot = null;
    message(selected ? "正在读取评鉴…" : "");
    if (!selected) return;
    try {
      const raw = JSON.parse(await selected.text());
      const result = await m.gameNotesSnapshot(raw);
      if (token !== generation || !dlg.open) return;
      snapshot = result.snapshot;
      message(counts(result.stats));
    } catch (e) {
      if (token !== generation || !dlg.open) return;
      message(e instanceof SyntaxError ? "文件不是有效的 JSON，请选择游戏里的 notes.json。" : e.message, true);
    }
  });
  $("#new-form").addEventListener("submit", async e => {
    e.preventDefault();
    refresh();
    if (!dlg.open || confirm.disabled) return;
    busy = name.disabled = base.disabled = file.disabled = cancel.disabled = true;
    refresh();
    try {
      await createList(name.value.trim(), base.value, snapshot);
      dlg.close();
    } catch (error) {
      message("创建失败：" + error.message, true);
    } finally {
      busy = name.disabled = base.disabled = file.disabled = cancel.disabled = false;
      refresh();
    }
  });
}

function addList(name, base, src) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const prefix = `list-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  let id = prefix;
  for (let n = 2; Object.hasOwn(m.lists, id); n++) id = `${prefix}-${n}`;
  m.lists[id] = {
    schema_version: 1,
    name,
    base: base || null,
    created: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    cards: JSON.parse(JSON.stringify(src?.cards || {})),
    relics: JSON.parse(JSON.stringify(src?.relics || {})),
  };
  if (src?.relics_by_character && Object.keys(src.relics_by_character).length) {
    m.lists[id].relics_by_character = JSON.parse(JSON.stringify(src.relics_by_character));
  }
  if (src && (src.complete || src === m.lists.main)) m.lists[id].complete = true;
  if (src?.cancelled) m.lists[id].cancelled = JSON.parse(JSON.stringify(src.cancelled));
  if (src?.fromGame) m.lists[id].fromGame = true;
  if (src?.gameFields) m.lists[id].gameFields = src.gameFields.map(row => [...row]);
  return id;
}

async function createList(name, baseKey, snapshot) {
  const src = baseKey === "game" ? snapshot : baseKey ? m.lists[baseKey.slice(5)] : null;
  if (baseKey && !src) throw new Error("请重新选择起点或文件。");
  if (src?.base && !Object.hasOwn(m.sources, src.base)) throw new Error("找不到所选榜单的底稿。");
  if (await flushSave() === false) throw new Error("当前榜单未保存，请先处理保存错误。");
  const id = addList(name, src?.base, src);
  // 先保存副本，成功后才切换，失败时保留原榜和正在编辑的条目。
  try {
    const { version } = await SG.backend.saveList(id, m.lists[id], "");
    if (version !== undefined) (m.versions ??= {})[id] = version;
  } catch (error) {
    delete m.lists[id];
    throw error;
  }
  await switchList(`list:${id}`);
  setStatus("已创建", "ok");
}

function safeFileName(name) {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().slice(0, 80) || "榜单";
}

function download(blob, filename) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fitText(ctx, text, maxWidth) {
  if (maxWidth === undefined || ctx.measureText(text).width <= maxWidth) return text;
  if (ctx.measureText("…").width > maxWidth) return "";
  let prefix = "";
  for (const char of text) {
    if (ctx.measureText(prefix + char + "…").width > maxWidth) break;
    prefix += char;
  }
  return prefix + "…";
}

async function loadExportImage(item, mode) {
  if (!item.image) return null;
  const image = new Image();
  image.src = (mode === "local" ? "../data/" : "./data/") + item.image;
  await image.decode();
  return image;
}

async function exportPng() {
  try {
    const width = 1080, margin = 24, left = 112, rowTop = 114;
    const font = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
    const colors = { S: "#f59e0b", A: "#a855f7", B: "#3b82f6", C: "#22c55e", D: "#64748b", "?": "#94a3b8" };
    const rarityColors = { 稀有: "#f59e0b", 罕见: "#38bdf8", 普通: "#94a3b8", 先古: "#c084fc",
      事件: "#5eead4", 任务: "#5eead4", 特殊: "#5eead4" };
    const cards = m.kind === "cards", role = characterName(m.character), kind = cards ? "卡牌" : "遗物";
    const listName = m.selName();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const groups = filteredGroups();
    const tiers = [...TIERS];
    if (ui.filter === "unrated" && groups["?"].length) tiers.push("?");
    const title = cards ? "卡牌梯度" : m.relicView ? "专属遗物梯度" : "通用遗物梯度";
    const scope = [];
    if (cards) {
      for (const [key, name] of [["pool:colorless", "无色卡"], ["pool:special", "特殊牌"], ["card-rarity:先古", "先古卡"]]) {
        if (!ui.off.has(key)) scope.push(name);
      }
    }
    if (ui.search.trim()) scope.push(`搜索「${ui.search.trim()}」`);
    const subtitle = [`榜单：${listName}`, new Date().toLocaleDateString("sv-SE"), ...scope].join("  ·  ");
    const imageWidth = cards ? 96 : 76, imageHeight = cards ? 124 : 76;
    const rows = tiers.map(tier => ({
      tier,
      chips: groups[tier].map(it => ({
        it, name: Model.displayName(it), cost: cards && it.cost != null ? String(it.cost) : "",
        star: cards && m.upgrade(it.id) === "good",
        rarity: rarityColors[it.rarity_zh?.replace(/遗物$/, "")] || "#64748b",
      })),
    }));
    const entries = rows.flatMap(row => row.chips);
    const images = await Promise.allSettled(entries.map(({ it }) => loadExportImage(it, SG.backend.mode)));
    entries.forEach((chip, i) => {
      chip.image = images[i].status === "fulfilled" ? images[i].value : null;
    });

    let top = rowTop;
    for (const row of rows) {
      row.top = top;
      let x = left, y = top + 12, lineHeight = 0;
      for (const chip of row.chips) {
        ctx.font = `600 14px ${font}`;
        chip.costWidth = chip.cost ? Math.ceil(ctx.measureText(chip.cost).width) + 14 : 0;
        ctx.font = `500 18px ${font}`;
        const chipWidth = 28 + chip.costWidth + (chip.cost ? 6 : 0)
          + Math.ceil(ctx.measureText(chip.name).width) + (chip.star ? 24 : 0);
        chip.w = chip.image ? imageWidth : Math.min(width - margin - 12 - left, chipWidth);
        if (x > left && x + chip.w > width - margin - 12) {
          x = left;
          y += lineHeight + 10;
          lineHeight = 0;
        }
        chip.x = x;
        chip.y = y;
        lineHeight = Math.max(lineHeight, chip.image ? imageHeight + 22 : 32);
        x += chip.w + 10;
      }
      row.h = Math.max(66, y + lineHeight + 12 - top);
      top += row.h + 10;
    }

    const height = top + 48;
    const dpr = Math.max(2, Math.min(3, Math.ceil(window.devicePixelRatio || 2)));
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);
    function box(x, y, w, h, radius, color, border) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, radius);
      ctx.fillStyle = color;
      ctx.fill();
      if (border) { ctx.strokeStyle = border; ctx.stroke(); }
    }
    function label(value, x, y, size, weight, color, maxWidth) {
      ctx.font = `${weight} ${size}px ${font}`;
      ctx.fillStyle = color;
      ctx.fillText(fitText(ctx, value, maxWidth), x, y);
    }
    ctx.fillStyle = "#0e161d";
    ctx.fillRect(0, 0, width, height);
    ctx.textBaseline = "middle";
    box(margin, 22, 48, 48, 10, "#5eead4");
    label("SG", 31, 47, 23, 750, "#10202a");
    label(`${role} · ${title}`, 86, 46, 30, 700, "#f1f5f9");
    if (cards) label("[数字] 费用    ✦ 推荐升级", 828, 46, 17, 500, "#5eead4");
    label(subtitle, margin, 88, 16, 400, "#a6b6c4", width - 2 * margin);
    for (const { tier, top, h, chips } of rows) {
      box(margin, top, width - margin * 2, h, 10, "#151f28", "#2a3a47");
      box(margin, top + 4, 6, h - 8, 3, colors[tier]);
      ctx.textAlign = "center";
      label(tier, margin + 38, top + h / 2 - 9, 28, 750, colors[tier]);
      label(String(chips.length), margin + 38, top + h / 2 + 15, 14, 500, "#b5c3ce");
      ctx.textAlign = "left";
      if (!chips.length) label("—", left, top + h / 2, 18, 400, "#81909d");
      for (const { x, y, w, name, cost, costWidth, star, rarity, image } of chips) {
        if (image) {
          const scale = Math.min(w / image.naturalWidth, imageHeight / image.naturalHeight);
          const iw = image.naturalWidth * scale, ih = image.naturalHeight * scale;
          ctx.drawImage(image, x + (w - iw) / 2, y + (imageHeight - ih) / 2, iw, ih);
          ctx.textAlign = "center";
          label(name, x + w / 2, y + imageHeight + 11, 14, 500, "#e5edf4", w);
          if (cost) {
            box(x + w - costWidth, y, costWidth, 22, 5, "#101923");
            label(cost, x + w - costWidth / 2, y + 11, 14, 600, "#dbeafe");
          }
          if (star) label("✦", x + 10, y + 11, 16, 600, "#5eead4");
          ctx.textAlign = "left";
          continue;
        }
        box(x, y, w, 32, 8, "#1b2732", "#2a3a47");
        box(x + 7, y + 13, 6, 6, 3, rarity);
        let tx = x + 19;
        if (cost) {
          box(tx, y + 5, costWidth, 22, 5, "#101923");
          label(cost, tx + 7, y + 16, 14, 600, "#dbeafe");
          tx += costWidth + 6;
        }
        label(name, tx, y + 16, 18, 500, "#e5edf4", x + w - tx - (star ? 30 : 8));
        if (star) label("✦", x + w - 24, y + 16, 19, 600, "#5eead4");
      }
    }
    label("SpireGrade 尖塔评鉴 · 杀戮尖塔2 评级榜", margin, top + 20, 16, 500, "#a6b6c4");
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("浏览器未能生成 PNG");
    download(blob, `spiregrade-${role}-${kind}-${safeFileName(listName)}.png`);
    setStatus("已导出图片", "ok");
  } catch (e) { setStatus(`导出图片失败：${e.message}`, "err"); }
}

function setupImportExport() {
  // ── 导出为图片 ──────────────────────────────────────────
  $("#export-png-btn").addEventListener("click", exportPng);

  $("#export-json-btn").addEventListener("click", async () => {
    try {
      await flushSave();
      await m.ensureDefaultMain();
      const { notes, counts } = m.exportPlayerNotes();
      download(new Blob([JSON.stringify(notes, null, 2)], { type: "application/json" }), "notes.json");
      $("#apply-summary").textContent = `已下载差异文件。卡牌 ${counts.cards} 条、通用遗物 ${counts.relics} 条、专属遗物 ${counts.relicChars} 条。`
        + (notes.resets ? "包含恢复默认指令。" : "未列出的字段保留游戏内修改。");
      $("#apply-dialog").showModal();
    } catch (e) { setStatus(`导出失败：${e.message}`, "err"); }
  });

  $("#backup-json").addEventListener("click", async () => {
    try {
      await flushSave();
      const blob = new Blob([JSON.stringify(m.exportSnapshot(), null, 2)], { type: "application/json" });
      download(blob, `spiregrade-${safeFileName(m.selName())}.json`);
      setStatus("已导出完整备份", "ok");
    } catch (e) { setStatus(`导出失败：${e.message}`, "err"); }
  });

  // ── 导入榜单 ────────────────────────────────────────────
  const dlg = $("#import-dialog"), file = $("#import-file"), modes = $("#import-mode");
  const char = $("#import-char"), summary = $("#import-summary"), confirm = $("#import-confirm");
  let payload, generation = 0, busy = false;
  const strategy = () => modes.querySelector("input:checked").value;
  const message = (text, error = false) => {
    summary.textContent = text;
    summary.classList.toggle("err", error);
  };

  $("#import-list").addEventListener("click", () => openImportDialog());

  function openImportDialog() {
    generation++;
    payload = null;
    file.value = "";
    confirm.disabled = true;
    message("请选择榜单文件。");
    $("#import-readonly").hidden = m.editable;
    modes.disabled = !m.editable;
    modes.querySelector('[value="copy"]').checked = true;
    char.replaceChildren();
    char.disabled = true;
    dlg.showModal();
  }
  function refreshPreview() {
    confirm.disabled = true;
    if (!payload || busy) return;
    const mode = strategy();
    char.disabled = mode !== "character";
    try {
      const plan = m.previewImport(payload.raw, mode, char.value);
      payload.plan = plan;
      const target = mode === "copy" ? "新副本「" + plan.list.name + "」" : "当前榜「" + m.selName() + "」";
      message(`${payload.label} → ${target} · 新增 ${plan.added}、修改 ${plan.changed}、删除 ${plan.removed} 条。`
        + (mode === "replace" ? " 全量替换会移除文件外的全部内容！" : ""));
      confirm.disabled = false;
    } catch (e) { message(e.message, true); }
  }
  modes.addEventListener("change", refreshPreview);
  dlg.addEventListener("close", () => { generation++; payload = null; });
  async function preview(selected) {
    if (busy) return;
    const token = ++generation;
    payload = null;
    confirm.disabled = true;
    if (!selected) { message("请选择榜单文件。"); return; }
    try {
      let raw = JSON.parse(await selected.text());
      if (token !== generation) return;
      const { stats, isPlayerNotes, name } = m.parseImportPayload(raw);
      const game = isPlayerNotes || (!name && /^notes(?: *\(\d+\))?\.json$/i.test(selected.name));
      if (game) {
        raw = (await m.gameNotesSnapshot(raw)).snapshot;
        raw.name = "游戏内评鉴";
      }
      if (token !== generation) return;
      modes.disabled = game || !m.editable;
      modes.querySelector('[value="copy"]').checked = true;
      modes.querySelector('[value="character"]').disabled = !stats.characters.length;
      char.replaceChildren(...stats.characters.map(c => new Option(characterName(c), c)));
      if (stats.characters.includes(m.character)) char.value = m.character;
      payload = { raw, game, label: (game ? "游戏存档与默认榜合成独立副本" : selected.name) + " · " + counts(stats) };
      refreshPreview();
    } catch (e) {
      if (token === generation) message(`无法读取榜单：${e.message}`, true);
    }
  }
  file.addEventListener("change", () => preview(file.files[0]));
  const drop = $("#import-drop");
  drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", e => {
    e.preventDefault();
    drop.classList.remove("over");
    preview(e.dataTransfer.files[0]);
  });
  $("#import-cancel").addEventListener("click", () => { if (!busy) dlg.close(); });
  dlg.addEventListener("cancel", e => { if (busy) e.preventDefault(); });
  confirm.addEventListener("click", async () => {
    if (busy || confirm.disabled || !payload?.plan) return;
    const mode = strategy(), { list } = payload.plan;
    if (mode !== "copy" && !window.confirm(summary.textContent + " 确认写入当前榜单？")) return;
    busy = true;
    modes.disabled = confirm.disabled = file.disabled = true;
    try {
      if (mode === "copy") {
        const id = addList(list.name, null, list);
        try {
          if (await flushSave() === false) throw new Error("当前榜单未保存。");
          const { version } = await SG.backend.saveList(id, m.lists[id], "");
          (m.versions ??= {})[id] = version;
        } catch (e) { delete m.lists[id]; throw e; }
        await switchList("list:" + id);
      } else {
        if (await flushSave() === false) throw new Error("当前榜单未保存。");
        const id = m.selId;
        const { version } = await SG.backend.saveList(id, list, m.versions?.[id] ?? "");
        (m.versions ??= {})[id] = version;
        m.lists[id] = list;
        ui.selectedId = null;
        render();
      }
      dlg.close();
      setStatus("已导入", "ok");
    } catch (e) { message(e.message, true); }
    finally {
      busy = file.disabled = false;
      modes.disabled = !m.editable || !!payload?.game;
      confirm.disabled = !payload;
    }
  });

  $("#save-shared").addEventListener("click", async () => {
    const id = addList("分享榜单（共享）", null, m.shared);
    m.select(`list:${id}`);
    try {
      await m.saveList();
    } catch (e) {
      delete m.lists[id];
      m.select("share:url");
      setStatus(`保存失败：${e.message}`, "err");
      return;
    }
    history.replaceState(null, "", location.pathname + location.search);
    delete m.shared;
    await switchList(`list:${id}`);
    setStatus("已保存为自建榜单", "ok");
  });
}

async function deleteList() {
  if (!m.editable) return;
  const message = SG.backend.mode === "browser"
    ? `确定从当前浏览器删除榜单「${m.selName()}」吗？删除前可先导出 JSON 备份。`
    : `确定删除榜单「${m.selName()}」吗？\n文件会移到 data/lists/_deleted/，需要时可以手动找回。`;
  if (!confirm(message)) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  try { await SG.backend.deleteList(m.selId); }
  catch (e) { setStatus(`删除失败：${e.message}`, "err"); return; }
  delete m.versions[m.selId];
  delete m.lists[m.selId];
  await switchList(null);
  setStatus("已删除", "ok");
}

// ---------- 初始化 ----------

function setupPoolResizer() {
  const layout = $(".layout");
  const resizer = $("#resizer");
  const clamp = (width) => Math.max(380, Math.min(720, width));
  ui.poolWidth = Number.isFinite(ui.poolWidth) ? clamp(ui.poolWidth) : 560;
  layout.style.setProperty("--pool-width", ui.poolWidth + "px");
  let pointerId = null;
  let startX, startWidth;
  resizer.addEventListener("pointerdown", (e) => {
    if (pointerId !== null || e.button !== 0) return;
    pointerId = e.pointerId;
    startX = e.clientX;
    startWidth = ui.poolWidth;
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("active");
  });
  resizer.addEventListener("pointermove", (e) => {
    if (e.pointerId !== pointerId) return;
    ui.poolWidth = clamp(startWidth - (e.clientX - startX));
    layout.style.setProperty("--pool-width", ui.poolWidth + "px");
    SG.savePref("poolWidth", String(ui.poolWidth));
  });
  function finish(e) {
    if (e.pointerId === pointerId) resizer.releasePointerCapture(e.pointerId);
  }
  resizer.addEventListener("pointerup", finish);
  resizer.addEventListener("pointercancel", finish);
  resizer.addEventListener("lostpointercapture", (e) => {
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    resizer.classList.remove("active");
  });
}

function setupControls() {
  window.addEventListener("scroll", hideHoverPreview, true);
  setupPoolResizer();
  setupImportExport();
  const filters = $("#filters");
  const toggle = $("#filter-toggle");
  function showFilters(open) {
    filters.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  }
  toggle.addEventListener("click", () => showFilters(filters.hidden));
  document.addEventListener("click", (e) => {
    if (!e.composedPath().includes(filters) && !toggle.contains(e.target)) showFilters(false);
  });

  const kindTabs = document.querySelectorAll(".tab[data-kind]");
  kindTabs.forEach(tab => tab.classList.toggle("active", tab.dataset.kind === m.kind));
  kindTabs.forEach((tab) =>
    tab.addEventListener("click", () => {
      m.kind = tab.dataset.kind;
      ui.selectedId = null;
      kindTabs.forEach((t) => t.classList.toggle("active", t === tab));
      render();
    }));

  const syncImgNote = () => {
    // 静态站的卡图托管在 GitHub，国内常常加载不出来，提示一次替代方案
    $("#img-note").hidden = !(SG.backend.mode === "browser" && ui.view === "image");
  };
  document.querySelectorAll(".view-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === ui.view);
    btn.addEventListener("click", () => {
      ui.view = btn.dataset.view;
      SG.savePref("view", ui.view);
      document.querySelectorAll(".view-btn").forEach((b) => b.classList.toggle("active", b === btn));
      syncImgNote();
      renderBoard();
      renderPool();
    });
  });
  syncImgNote();

  const chars = m.characters();
  if (!chars.includes(m.character)) m.character = chars[0];
  $("#character").innerHTML = chars.map((c) => `<option value="${c}">${CHARACTER_NAMES[c] ?? c}</option>`).join("");
  $("#character").value = m.character;
  $("#character").addEventListener("change", (e) => { m.character = e.target.value; ui.selectedId = null; render(); });
  $("#relic-view").addEventListener("change", (e) => {
    m.relicByCharacter = e.target.value === "1";
    SG.savePref("relicByCharacter", m.relicByCharacter ? "1" : "0");
    ui.selectedId = null;
    render();
  });

  $("#list").addEventListener("change", (e) => switchList(e.target.value));
  setupNewDialog();
  $("#delete-list").addEventListener("click", deleteList);

  // 拖回待分池 = 恢复默认（空白榜单下就是变回未评级）
  const pool = $("#pool");
  pool.addEventListener("dragover", (e) => { e.preventDefault(); pool.classList.add("drop"); });
  pool.addEventListener("dragleave", () => pool.classList.remove("drop"));
  pool.addEventListener("drop", (e) => {
    e.preventDefault();
    pool.classList.remove("drop");
    const id = e.dataTransfer.getData("text/plain");
    if (!id) return;
    setTier(id, null);
  });
  $("#search").addEventListener("input", (e) => { ui.search = e.target.value; renderBoard(); renderPool(); });
  $("#filter").addEventListener("change", (e) => { ui.filter = e.target.value; renderBoard(); });

  document.addEventListener("keydown", (e) => {
    if (document.querySelector("dialog[open]")) return;
    if (e.key === "Escape") {
      showFilters(false);
      selectItem(null);
      return;
    }
    if (!ui.selectedId || !m.canEdit || e.ctrlKey || e.metaKey || e.altKey) return;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    const k = e.key.toUpperCase();
    if (TIERS.includes(k)) setTier(ui.selectedId, k);
    else if (k === "0") setTier(ui.selectedId, null);
  });
  window.addEventListener("beforeunload", () => {
    if (saveTimer && m.list) SG.backend.flushUnload(m.selId, m.list, m.versions?.[m.selId] ?? "");
  });
}

async function init() {
  try {
    m = new Model(await SG.loadAll());
    await m.ensureDefaultMain();
  } catch (e) {
    const hint = SG.backend.mode === "browser" ? "请通过 HTTP/HTTPS 打开本页，并检查网络连接。"
      : "请在项目根目录运行 <code>python3 tools/dashboard_server.py</code>，再通过 http://127.0.0.1:8765 打开本页（不要直接双击 HTML 文件）。如果服务是旧版本，请先关掉再重新启动。";
    document.body.insertAdjacentHTML("afterbegin",
      `<div class="banner">数据加载失败：${escapeHtml(e.message)}。${hint}</div>`);
    $("#source-line").textContent = "未加载数据";
    return;
  }
  $("#storage-warning").hidden = !SG.isVolatileBackend(m);
  m.onFork = () => {
    rememberList();
    renderListOptions();
    renderHeader(); // 保留正在输入的文本框和光标
  };
  let openList;
  try {
    openList = sessionStorage.getItem("sg_open_list");
    if (openList) sessionStorage.removeItem("sg_open_list");
  } catch { /* 浏览器可能禁用会话存储 */ }
  m.select(openList ? `list:${openList}` : new URLSearchParams(location.search).get("list") || SG.loadPref("list", ""));
  setStatus("已加载", "ok");
  const token = SG.readHashData();
  if (token) {
    try { m.loadShared(await SG.decodeShareData(token, m.catalog)); }
    catch (e) { setStatus(`分享链接读取失败：${e.message}`, "err"); }
  }
  SG.backend.onChange?.(event => {
    if (event.data.id === m.selId && m.editable) setStatus("其他窗口已更新此榜单", "");
  });
  m.readView(location.search);
  setupControls();
  renderListOptions();
  render();
}

init();
