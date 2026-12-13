// 尖塔评鉴 · 榜单展示页（只读，鼠标悬停放大；数据变化时自动刷新）

const { ROWS, CHARACTER_NAMES, POOL_NAMES, escapeHtml, formatDesc, tierColor, Model } = SG;
const REFRESH_MS = 3000; // 自动刷新间隔

let m = null;
let search = "";
let viewMode = SG.loadPref("view", "image");
let lastState = "";

const $ = (sel) => document.querySelector(sel);

function render() {
  $("#relic-view").hidden = m.kind !== "relics";
  $("#relic-view").value = m.relicByCharacter ? "1" : "0";
  const who = m.kind === "cards" ? `${CHARACTER_NAMES[m.character] ?? m.character} 卡牌评级` : `${CHARACTER_NAMES[m.character] ?? m.character} 遗物评级`;
  $("#title").textContent = who;
  const base = m.base;
  $("#sub").textContent = m.selType === "source"
    ? `榜单：${m.selName()}（快照 ${base?.snapshot_date ?? "未知"}）`
    : `榜单：${m.selName()}${base ? ` · 基于 ${m.baseName()}` : ""}`;
  document.title = `${who} · ${m.selName()}`;
  $("#edit-link").href = m.pageLink("./", location.hash);

  $("#edit-link").textContent = SG.backend.mode === "local" ? "✏ 编辑评级"
    : m.selType !== "share" ? "✏ 自定义我的评级"
    : m.memoryOnly ? "✏ 在编辑页打开分享榜单" : "✏ 保存为我的版本";

  const q = search.trim().toLowerCase();
  const groups = m.grouped((it) => m.isSpecial(it) ? false : !q || [it.id, it.name_en, it.name_zh].some((s) => s && s.toLowerCase().includes(q)));
  const rows = $("#rows");
  rows.className = `kind-${m.kind}`;
  rows.innerHTML = "";
  for (const t of ROWS) {
    if (t === "?" && !groups[t].length) continue;
    const row = document.createElement("section");
    row.className = "row";
    row.innerHTML =
      `<div class="label" style="color:${tierColor(t)}">${t === "?" ? '<span class="q">未评级</span>' : t}<small>${groups[t].length}</small></div>` +
      `<div class="tiles"></div>`;
    const box = row.querySelector(".tiles");
    if (!groups[t].length) box.innerHTML = `<span class="empty">—</span>`;
    for (const it of groups[t]) box.appendChild(viewMode === "image" ? makeTile(it, t) : makeChip(it, t));
    rows.appendChild(row);
  }
}

function makeTile(it, tier) {
  const tile = document.createElement("div");
  tile.className = "tile";
  const name = escapeHtml(Model.displayName(it));
  tile.innerHTML = `<img alt="${name}" loading="lazy">` + (m.kind === "relics" ? `<span class="r-name">${name}</span>` : "");
  SG.loadImage(tile.querySelector("img"), it.image, it.image_src);
  tile.addEventListener("mouseenter", () => showPreview(tile, it, tier));
  tile.addEventListener("mouseleave", hidePreview);
  tile.addEventListener("click", () => showPreview(tile, it, tier)); // 触屏点按也能看
  return tile;
}

/// 文字模式：卡图加载不了时的替代显示，名字和费用才是必须的信息
function makeChip(it, tier) {
  const chip = document.createElement("span");
  chip.className = "chip";
  const cost = m.kind === "cards" && it.cost !== undefined && it.cost !== ""
    ? `<span class="cost">${escapeHtml(it.cost)}</span>` : "";
  chip.innerHTML = cost + escapeHtml(Model.displayName(it));
  chip.addEventListener("click", () => showPreview(chip, it, tier));
  return chip;
}

function showPreview(tile, it, tier) {
  const p = $("#preview");
  const e = m.entry(it.id) ?? {};
  const comment = m.comment(it.id);
  const isCard = m.kind === "cards";
  const meta = isCard
    ? [it.color === "colorless" ? POOL_NAMES.colorless : m.isSpecial(it) ? POOL_NAMES.special : null, it.rarity_zh, it.type_zh]
    : [it.pool === "shared" ? POOL_NAMES.shared : `${CHARACTER_NAMES[it.pool] ?? it.pool}专属`, it.rarity_zh];
  const tierPill = `<span class="pv-tier" style="background:${tierColor(tier)}">${tier === "?" ? "未评级" : `${tier} 级`}</span>`;

  const name = escapeHtml(Model.displayName(it));
  let top;
  if (isCard) {
    top = `<div class="pv-cards">
        <div class="pv-col"><img alt="${name}">${tierPill}</div>
        ${it.image_upg || it.image_upg_src ? `<div class="pv-col"><img data-upgraded alt="${name}"><span class="pv-cap">升级后</span></div>` : ""}
      </div>`;
  } else {
    top = `<div class="pv-relic">
        <img alt="${name}">
        <div>
          <div class="pv-name">${escapeHtml(Model.displayName(it))}</div>
          <div class="pv-meta">${meta.filter(Boolean).map(escapeHtml).join(" · ")}</div>
          ${it.description_zh ? `<p class="pv-desc">${formatDesc(it.description_zh)}</p>` : ""}
          <div style="margin-top:8px">${tierPill}</div>
        </div>
      </div>`;
  }

  p.className = `preview ${isCard ? "card" : "relic"}`;
  p.innerHTML = top + `
    <div class="pv-section">
      <div class="pv-label">评级理由${m.relicView && !e.comment && comment ? " · 沿用通用" : ""}${isCard ? ` · <span class="pv-meta">${meta.filter(Boolean).map(escapeHtml).join(" · ")}</span>` : ""}</div>
      ${e.upgrade ? `<div class="pv-tags"><span>${e.upgrade === "good" ? "✦ 推荐升级" : "✧ 升级收益低"}</span></div>` : ""}
      <div class="pv-reason${comment ? "" : " empty-reason"}">${comment ? escapeHtml(comment) : "暂无评论"}</div>
    </div>`;
  for (const img of p.querySelectorAll("img")) {
    img.addEventListener("load", () => placePreview(tile), { once: true });
    if (img.hasAttribute("data-upgraded")) SG.loadImage(img, it.image_upg, it.image_upg_src);
    else SG.loadImage(img, it.image, it.image_src);
  }
  p.hidden = false;
  placePreview(tile);
}

function placePreview(tile) {
  const p = $("#preview");
  if (p.hidden) return;
  // 放在悬停项右侧，放不下就放左侧；上下不超出窗口
  const r = tile.getBoundingClientRect();
  const pw = p.offsetWidth;
  const ph = p.offsetHeight;
  const gap = 12;
  let left = r.right + gap;
  if (left + pw > innerWidth - 8) left = r.left - gap - pw;
  left = Math.max(8, Math.min(left, innerWidth - pw - 8));
  const top = Math.max(8, Math.min(r.top + r.height / 2 - ph / 2, innerHeight - ph - 8));
  p.style.left = `${left}px`;
  p.style.top = `${top}px`;
}

function hidePreview() {
  $("#preview").hidden = true;
}

function renderListOptions() {
  const opts = m.options();
  const group = (type, label) => {
    const items = opts.filter((o) => o.type === type);
    return items.length
      ? `<optgroup label="${label}">${items.map((o) => `<option value="${escapeHtml(o.key)}">${escapeHtml(o.name)}</option>`).join("")}</optgroup>`
      : "";
  };
  $("#list").innerHTML = group("share", "分享榜单") + group("list", "自建榜单") + group("source", "原始榜单");
  $("#list").value = m.sel;
}

async function refresh() {
  try {
    const state = await SG.backend.pollState();
    const s = JSON.stringify(state);
    if (s === lastState) return;
    lastState = s;
    m.sources = state.sources;
    m.lists = state.lists;
    m.select(m.sel);
    hidePreview();
    renderListOptions();
    render();
  } catch { /* 服务暂时不可用时保持当前画面 */ }
}

async function init() {
  try {
    m = new Model(await SG.loadAll());
    lastState = JSON.stringify({ sources: m.sources, lists: m.lists });
  } catch (e) {
    const hint = SG.backend.mode === "browser" ? "请通过 HTTP/HTTPS 打开本页，并检查网络连接。"
      : "请在项目根目录运行 <code>python3 tools/dashboard_server.py</code>，再打开 http://127.0.0.1:8765/dashboard/view.html 。";
    const el = $("#error");
    el.hidden = false;
    el.innerHTML = `数据加载失败：${escapeHtml(e.message)}。${hint}`;
    return;
  }
  $("#storage-warning").hidden = !SG.isVolatileBackend(m);
  m.select(new URLSearchParams(location.search).get("list") || SG.loadPref("list", ""));

  const token = SG.readHashData();
  if (token) {
    try { m.loadShared(await SG.decodeShareData(token, m.catalog)); }
    catch (e) {
      $("#error").hidden = false;
      $("#error").textContent = `分享链接读取失败：${e.message}`;
    }
  }
  m.readView(location.search);
  $("#relic-view").addEventListener("change", e => {
    m.relicByCharacter = e.target.value === "1";
    SG.savePref("relicByCharacter", e.target.value);
    hidePreview();
    render();
  });
  let savingCopy = false;
  $("#edit-link").addEventListener("click", async event => {
    if (SG.backend.mode !== "browser" || m.selType !== "share" || m.memoryOnly) return;
    event.preventDefault();
    if (savingCopy) return;
    savingCopy = true;
    try {
      const snapshot = await SG.decodeShareData(SG.readHashData(), m.catalog);
      const copy = new Model(await SG.loadAll());
      if (copy.memoryOnly) {
        location.href = $("#edit-link").href;
        return;
      }
      let stamp = Date.now();
      while (Object.hasOwn(copy.lists, `shared-${stamp}`)) stamp++;
      const id = `shared-${stamp}`;
      copy.lists[id] = { name: "分享榜单（共享）" };
      copy.select(`list:${id}`);
      copy.importSnapshot(snapshot, { mode: "replace" });
      await copy.saveList();
      sessionStorage.setItem("sg_open_list", id);
      location.href = m.pageLink("./");
    } catch (error) {
      $("#error").hidden = false;
      $("#error").textContent = `保存失败：${error.message}`;
    } finally { savingCopy = false; }
  });
  const chars = m.characters();
  if (!chars.includes(m.character)) m.character = chars[0];
  $("#character").innerHTML = chars.map((c) => `<option value="${c}">${CHARACTER_NAMES[c] ?? c}</option>`).join("");
  $("#character").value = m.character;
  $("#character").addEventListener("change", (e) => { m.character = e.target.value; render(); });

  renderListOptions();
  $("#list").addEventListener("change", (e) => { m.select(e.target.value); render(); });

  document.querySelectorAll(".seg-btn[data-kind]").forEach(btn => btn.classList.toggle("active", btn.dataset.kind === m.kind));
  document.querySelectorAll(".seg-btn[data-kind]").forEach((btn) =>
    btn.addEventListener("click", () => {
      m.kind = btn.dataset.kind;
      document.querySelectorAll(".seg-btn[data-kind]").forEach((b) => b.classList.toggle("active", b === btn));
      hidePreview();
      render();
    }));
  $("#search").addEventListener("input", (e) => { search = e.target.value; render(); });
  if (!["image", "text"].includes(viewMode)) viewMode = "image";
  const viewBtns = document.querySelectorAll(".seg-btn[data-view]");
  const syncView = () => {
    viewBtns.forEach(b => b.classList.toggle("active", b.dataset.view === viewMode));
    // 静态站的卡图托管在 GitHub，国内常常加载不出来，提示一次替代方案
    $("#img-note").hidden = !(SG.backend.mode === "browser" && viewMode === "image");
  };
  viewBtns.forEach(btn => btn.addEventListener("click", () => {
    viewMode = btn.dataset.view;
    SG.savePref("view", viewMode);
    hidePreview();
    syncView();
    render();
  }));
  syncView();
  window.addEventListener("scroll", hidePreview, { passive: true });

  render();
  SG.backend.onChange?.(refresh);
  setInterval(refresh, REFRESH_MS);
}

init();
