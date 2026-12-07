// Token Launch Radar — board UI. Reads window.RADAR (rows, live, fit,
// offsets, validation, meta) and renders the board, the live-tokens tab,
// the methodology tab and the per-protocol detail panel. No network: every
// number on this page comes from the data file that ships beside it.

const D = window.RADAR;
const rows = D.rows;
const liveRows = D.live;
const fit = D.fit;
const validation = D.validation;
const meta = D.meta;

// --- formatters ------------------------------------------------------------

function usd(n) {
  if (n === null || n === undefined) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (abs >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (abs >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + Math.round(n);
}

function usdFull(n) {
  return "$" + Math.round(n).toLocaleString("en-US");
}

function pct1(frac) {
  if (frac === null || frac === undefined) return "—";
  return (frac * 100).toFixed(1) + "%";
}

function signedPct(frac) {
  if (frac === null || frac === undefined) return "—";
  const sign = frac > 0 ? "+" : "";
  return sign + (frac * 100).toFixed(1) + "%";
}

function mult(m) {
  return "×" + m.toFixed(3);
}

function ageText(days) {
  if (days === null || days === undefined) return "unknown";
  if (days < 30) return days + " days";
  if (days < 365) return Math.round(days / 30) + " months";
  return (days / 365).toFixed(1) + " years";
}

function esc(s) {
  return String(s === null || s === undefined ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// --- state -----------------------------------------------------------------

const state = {
  tab: "board",
  q: "",
  cat: "",
  chain: "",
  minTvl: 0,
  watch: false,
  sort: "rank",
  dir: 1,
};

const bySlug = {};
for (const r of rows) bySlug[r.slug] = r;

function $(id) {
  return document.getElementById(id);
}

// --- filters ---------------------------------------------------------------

function fillSelects() {
  const cats = [...new Set(rows.map((r) => r.category).filter(Boolean))].sort();
  const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
  for (const c of cats) {
    const opt = document.createElement("option");
    opt.value = c;
    opt.textContent = c;
    $("catFilter").appendChild(opt);
  }
  for (const c of chains) {
    const opt = document.createElement("option");
    opt.value = c;
    opt.textContent = c;
    $("chainFilter").appendChild(opt);
  }
}

function visibleRows() {
  const q = state.q.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !(r.name.toLowerCase().includes(q) || r.slug.includes(q))) return false;
    if (state.cat && r.category !== state.cat) return false;
    if (state.chain && !r.chains.includes(state.chain)) return false;
    if (state.minTvl && r.tvl_usd < state.minTvl) return false;
    if (state.watch && !r.watchlist) return false;
    return true;
  });
}

function compareRows(a, b) {
  const key = state.sort;
  let va = a[key];
  let vb = b[key];
  if (va === null || va === undefined) return 1;
  if (vb === null || vb === undefined) return -1;
  if (typeof va === "string") return state.dir * va.localeCompare(vb);
  return state.dir * (va - vb);
}

// --- board rendering ---------------------------------------------------------

function renderBoard() {
  const list = visibleRows().sort(compareRows);
  const body = $("boardBody");
  let html = "";
  for (const r of list) {
    const change = r.change_7d === null
      ? '<span>—</span>'
      : '<span class="' + (r.change_7d >= 0 ? "pos" : "neg") + '">' + signedPct(r.change_7d / 100) + "</span>";
    html += '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === state.openSlug ? ' class="selected"' : "") + ">"
      + '<td class="num">' + r.rank + "</td>"
      + "<td><b>" + esc(r.name) + "</b></td>"
      + "<td>" + esc(r.category || "—") + "</td>"
      + '<td class="chain-tag">' + esc(r.chains.slice(0, 2).join(", ")) + (r.chains.length > 2 ? " +" + (r.chains.length - 2) : "") + "</td>"
      + '<td class="num">' + usd(r.tvl_usd) + "</td>"
      + '<td class="num">' + change + "</td>"
      + '<td class="num"><b>' + usd(r.implied_value_usd) + "</b></td>"
      + "<td>" + (r.watchlist ? '<span class="watch-badge">Watchlist</span>' : "") + "</td>"
      + "</tr>";
  }
  body.innerHTML = html;
  $("rowCount").textContent = list.length + " of " + rows.length + " shown";
  for (const th of document.querySelectorAll("#boardTable th[data-sort]")) {
    th.classList.toggle("sorted", th.dataset.sort === state.sort);
    th.textContent = th.textContent.replace(/ [▲▼]$/, "")
      + (th.dataset.sort === state.sort ? (state.dir === 1 ? " ▲" : " ▼") : "");
  }
  body.querySelectorAll("tr").forEach((tr) => {
    tr.addEventListener("click", () => openDetail(tr.dataset.slug));
  });
}

// --- detail panel ------------------------------------------------------------

function openDetail(slug) {
  const r = bySlug[slug];
  if (!r) return;
  state.openSlug = slug;
  const b = r.breakdown;
  const w = validation.shrinkWeight;
  const rawSlope = (fit.b - w) / (1 - w);
  const steps = r.farm_steps.map((s) => "<li>" + esc(s) + "</li>").join("");
  $("detailBody").innerHTML =
    "<h2>" + esc(r.name) + "</h2>"
    + '<p class="sub">' + esc(r.slug) + " · " + esc(r.category || "Uncategorised")
    + " · " + esc(r.chains.join(", ")) + "</p>"
    + '<dl class="kv">'
    + "<dt>Implied value</dt><dd class=\"big\">" + usdFull(r.implied_value_usd) + "</dd>"
    + "<dt>Board rank</dt><dd>#" + r.rank + (r.watchlist ? " · Watchlist" : "") + "</dd>"
    + "<dt>TVL</dt><dd>" + usdFull(r.tvl_usd) + "</dd>"
    + "<dt>7-day TVL change</dt><dd>" + (r.change_7d === null ? "—" : signedPct(r.change_7d / 100)) + "</dd>"
    + "<dt>Tracked for</dt><dd>" + ageText(r.age_days) + "</dd>"
    + "</dl>"
    + "<h3>How the value is built</h3>"
    + '<dl class="kv">'
    + "<dt>Size-curve base value</dt><dd>" + usdFull(b.baseValue) + "</dd>"
    + "<dt>Category multiplier</dt><dd>" + mult(b.categoryMult) + "</dd>"
    + "<dt>Growth multiplier</dt><dd>" + mult(b.growthMult) + "</dd>"
    + "<dt>Maturity multiplier</dt><dd>" + mult(b.maturityMult) + "</dd>"
    + "<dt>Size-curve slope (shrunk)</dt><dd>" + b.slopeShrunk.toFixed(3)
    + " · raw " + rawSlope.toFixed(3) + " shrunk halfway to flat 1.000</dd>"
    + "<dt>Implied value</dt><dd class=\"big\">" + usdFull(b.impliedValue) + "</dd>"
    + "</dl>"
    + "<h3>Farm plan · est. outlay $" + r.total_outlay_usd.toFixed(2) + "</h3>"
    + '<ol class="steps">' + steps + "</ol>"
    + '<p class="footnote">A protocol on this board records no token in the snapshot; that is not proof it has none. Never pay anyone to claim an airdrop on your behalf.</p>';
  $("detail").classList.remove("hidden");
  renderBoard();
  if (window.location.hash !== "#detail=" + slug) {
    history.replaceState(null, "", "#detail=" + slug);
  }
}

function closeDetail() {
  state.openSlug = null;
  $("detail").classList.add("hidden");
  renderBoard();
  if (window.location.hash.startsWith("#detail=")) {
    history.replaceState(null, "", "#");
  }
}

// --- live-tokens tab -----------------------------------------------------------

function renderLive() {
  let html = "";
  liveRows.forEach((r, i) => {
    const change = r.change_7d === null
      ? "<span>—</span>"
      : '<span class="' + (r.change_7d >= 0 ? "pos" : "neg") + '">' + signedPct(r.change_7d / 100) + "</span>";
    html += "<tr>"
      + '<td class="num">' + (i + 1) + "</td>"
      + "<td><b>" + esc(r.name) + "</b></td>"
      + "<td>" + esc(r.category || "—") + "</td>"
      + '<td class="chain-tag">' + esc(r.chains.slice(0, 2).join(", ")) + (r.chains.length > 2 ? " +" + (r.chains.length - 2) : "") + "</td>"
      + '<td class="num">' + usd(r.tvl_usd) + "</td>"
      + '<td class="num"><b>' + usd(r.mcap_usd) + "</b></td>"
      + '<td class="num">' + change + "</td>"
      + "</tr>";
  });
  $("liveBody").innerHTML = html;
}

// --- methodology tab -----------------------------------------------------------

function renderMethod() {
  const w = validation.shrinkWeight;
  const rawSlope = (fit.b - w) / (1 - w);
  const v = validation;
  const second = v.secondSplit;
  $("methodBody").innerHTML =
    "<h2>How this radar works</h2>"
    + "<p>Each protocol is valued as if it issued a token tomorrow and that token behaved like the tokens already trading. "
    + "A size curve is fitted on the " + fit.n + " protocols that already have a token: log market cap against log TVL. "
    + "Its slope is " + rawSlope.toFixed(3) + " raw, shrunk halfway toward the flat multiple's slope of 1.000, giving a board slope of "
    + fit.b.toFixed(3) + " and an intercept of " + fit.a.toFixed(3) + ". Each category with at least five fitted protocols gets its own "
    + "multiplier from its mean residual, shrunk toward 1 for thin categories. Recent growth and tracking age then adjust the value. "
    + "Nothing is tuned on the board itself: every number is fitted at runtime from the sealed snapshot.</p>"
    + "<h3>Held-out validation — read this before trusting the board</h3>"
    + "<p>The token set is split into deterministic folds by slug hash. Each model is fitted on the training fold only and scored on protocols it never saw. "
    + "Errors are absolute percentage errors against the real market cap; log R² is the fit in log space. Lower error is better; higher log R² is better.</p>"
    + "<h3>Primary split — " + v.trainN + " trained, " + v.heldOutN + " held out</h3>"
    + "<table><thead><tr><th>Model</th><th>Median error</th><th>Mean error</th><th>Log R²</th></tr></thead><tbody>"
    + "<tr><td>Shrunk curve (this board)</td><td>" + pct1(v.curve.medianApe) + "</td><td>" + pct1(v.curve.meanApe) + "</td><td>" + v.curve.logR2.toFixed(3) + "</td></tr>"
    + "<tr><td>Flat 0.25 × TVL</td><td>" + pct1(v.flat.medianApe) + "</td><td>" + pct1(v.flat.meanApe) + "</td><td>" + v.flat.logR2.toFixed(3) + "</td></tr>"
    + "<tr><td>Unshrunk curve</td><td>" + pct1(v.unshrunk.medianApe) + "</td><td>" + pct1(v.unshrunk.meanApe) + "</td><td>" + v.unshrunk.logR2.toFixed(3) + "</td></tr>"
    + "</tbody></table>"
    + "<h3>Second split — " + second.trainN + " trained, " + second.heldOutN + " held out</h3>"
    + "<table><thead><tr><th>Model</th><th>Median error</th><th>Mean error</th><th>Log R²</th></tr></thead><tbody>"
    + "<tr><td>Shrunk curve (this board)</td><td>" + pct1(second.curve.medianApe) + "</td><td>" + pct1(second.curve.meanApe) + "</td><td>" + second.curve.logR2.toFixed(3) + "</td></tr>"
    + "<tr><td>Flat 0.25 × TVL</td><td>" + pct1(second.flat.medianApe) + "</td><td>" + pct1(second.flat.meanApe) + "</td><td>" + second.flat.logR2.toFixed(3) + "</td></tr>"
    + "<tr><td>Unshrunk curve</td><td>" + pct1(second.unshrunk.medianApe) + "</td><td>" + pct1(second.unshrunk.meanApe) + "</td><td>" + second.unshrunk.logR2.toFixed(3) + "</td></tr>"
    + "</tbody></table>"
    + "<p>On the primary split the shrunk curve beats the flat multiple on median and mean error, but not on log R²; on the second split it is far ahead of the flat multiple on all three measures and roughly at parity with the unshrunk curve. "
    + "These errors are large in absolute terms — a median error near 80% means the typical implied value is off by almost as much as the value itself — so treat every row as a ranking signal, not a price.</p>"
    + "<h3>What the board covers</h3>"
    + "<p>The board holds " + meta.board_rows + " rows: all " + meta.watchlist_count + " watchlist protocols (TVL at or above "
    + usd(meta.floor_usd) + ", no token recorded, not a wrapped, staked or bridged product of a token that trades) plus the "
    + (meta.board_rows - meta.watchlist_count) + " largest early pre-token protocols below the floor. "
    + "The snapshot itself covers " + meta.protocol_count + " protocols as of " + esc(meta.as_of) + ".</p>";
}

// --- tabs, hash, wiring ------------------------------------------------------

function showTab(name) {
  state.tab = name;
  for (const t of ["board", "live", "method"]) {
    $("panel" + t[0].toUpperCase() + t.slice(1)).classList.toggle("hidden", t !== name);
    $("tab" + t[0].toUpperCase() + t.slice(1)).classList.toggle("active", t === name);
  }
  if (name === "live") renderLive();
  if (name === "method") renderMethod();
}

function readHash() {
  const hash = window.location.hash;
  if (hash.startsWith("#detail=")) {
    openDetail(decodeURIComponent(hash.slice(8)));
  } else if (hash === "#filter=watchlist") {
    state.watch = true;
    $("watchOnly").checked = true;
    renderBoard();
  }
}

function wire() {
  $("q").addEventListener("input", (e) => { state.q = e.target.value; renderBoard(); });
  $("catFilter").addEventListener("change", (e) => { state.cat = e.target.value; renderBoard(); });
  $("chainFilter").addEventListener("change", (e) => { state.chain = e.target.value; renderBoard(); });
  $("tvlFilter").addEventListener("change", (e) => { state.minTvl = Number(e.target.value); renderBoard(); });
  $("watchOnly").addEventListener("change", (e) => { state.watch = e.target.checked; renderBoard(); });
  document.querySelectorAll("#boardTable th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      if (state.sort === th.dataset.sort) state.dir = -state.dir;
      else { state.sort = th.dataset.sort; state.dir = 1; }
      renderBoard();
    });
  });
  for (const t of ["board", "live", "method"]) {
    $("tab" + t[0].toUpperCase() + t.slice(1)).addEventListener("click", () => showTab(t));
  }
  $("detailClose").addEventListener("click", closeDetail);
}

// --- init --------------------------------------------------------------------

$("snapshotNote").innerHTML =
  "Snapshot " + esc(meta.as_of) + "<br>" + meta.protocol_count + " protocols · "
  + meta.watchlist_count + " on the watchlist<br>" + meta.board_rows + " rows on this board";
fillSelects();
wire();
renderBoard();
readHash();
