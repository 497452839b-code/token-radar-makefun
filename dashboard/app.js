// Token Launch Radar — dashboard logic. Runs after ../data.js sets window.RADAR.
(function () {
  'use strict';

  var R = window.RADAR;
  var metaLine = document.getElementById('meta-line');

  if (!R) {
    metaLine.textContent = 'Dashboard data failed to load.';
    return;
  }

  // ---- Formatters ----
  function fmtUsd(n) {
    if (n == null || isNaN(n)) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function fmtPct(x) {
    if (x == null || isNaN(x)) return '—';
    var sign = x > 0 ? '+' : (x < 0 ? '-' : '');
    return sign + Math.abs(x).toFixed(1) + '%';
  }
  function fmtAge(d) {
    if (d == null || isNaN(d)) return '—';
    if (d < 365) return d + 'd';
    return (d / 365).toFixed(1) + 'y';
  }
  function fmtMult(x) {
    return x.toFixed(2) + 'x';
  }
  function fmtMoney(n) {
    if (n == null || isNaN(n)) return '—';
    return '$' + Number(n).toFixed(2);
  }
  function esc(s) {
    if (s == null) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  var rows = R.rows || [];
  var live = R.live || [];
  var fit = R.fit || {};
  var validation = R.validation || {};
  var offsets = R.offsets || {};
  var meta = R.meta || {};

  // ---- Header lines ----
  metaLine.textContent = 'Snapshot as of ' + meta.as_of + ' · Source: ' + meta.source;
  document.getElementById('counts-line').textContent =
    meta.protocol_count + ' protocols · ' + meta.watchlist_count + ' watchlist · ' +
    meta.board_rows + ' board rows · ' + meta.live_rows + ' live tokens';

  // ---- Populate filter dropdowns ----
  var fCat = document.getElementById('f-cat');
  var fChain = document.getElementById('f-chain');

  (function populateFilters() {
    var cats = {}, hasNone = false, chains = {};
    rows.forEach(function (r) {
      if (r.category == null) hasNone = true;
      else cats[r.category] = true;
      (r.chains || []).forEach(function (c) { chains[c] = true; });
    });
    Object.keys(cats).sort().forEach(function (c) {
      var o = document.createElement('option');
      o.value = c; o.textContent = c;
      fCat.appendChild(o);
    });
    if (hasNone) {
      var o = document.createElement('option');
      o.value = '__none__'; o.textContent = 'Uncategorised';
      fCat.appendChild(o);
    }
    Object.keys(chains).sort().forEach(function (c) {
      var o = document.createElement('option');
      o.value = c; o.textContent = c;
      fChain.appendChild(o);
    });
  })();

  // ---- Sort state ----
  var sortState = { key: 'rank', dir: 1 };
  var rowBySlug = {};
  rows.forEach(function (r) { rowBySlug[r.slug] = r; });

  // ---- Filtering ----
  function applyFilters() {
    var q = document.getElementById('q').value.trim().toLowerCase();
    var cat = fCat.value;
    var chain = fChain.value;
    var watch = document.getElementById('f-watch').checked;
    var minTvlRaw = document.getElementById('f-min-tvl').value;
    var minTvl = parseFloat(minTvlRaw);
    var hasMin = !(minTvlRaw === '' || isNaN(minTvl));

    return rows.filter(function (r) {
      if (q) {
        var hay = (r.name + ' ' + r.slug).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      if (cat) {
        if (cat === '__none__') { if (r.category != null) return false; }
        else if (r.category !== cat) return false;
      }
      if (chain) {
        if (!(r.chains || []).some(function (c) { return c === chain; })) return false;
      }
      if (watch && !r.watchlist) return false;
      if (hasMin && (r.tvl_usd == null || r.tvl_usd < minTvl)) return false;
      return true;
    });
  }

  // ---- Sorting ----
  function sortRows(list) {
    var key = sortState.key, dir = sortState.dir;
    var alpha = (key === 'name' || key === 'category');
    var nullable = (key === 'change_7d' || key === 'age_days');
    var copy = list.slice();
    copy.sort(function (a, b) {
      var va = a[key], vb = b[key], cmp;
      if (nullable) {
        var an = (va == null), bn = (vb == null);
        if (an && bn) cmp = 0;
        else if (an) return 1;   // nulls last regardless of dir
        else if (bn) return -1;
        else cmp = va < vb ? -1 : (va > vb ? 1 : 0);
      } else if (alpha) {
        var sa = (va == null ? '' : String(va)).toLowerCase();
        var sb = (vb == null ? '' : String(vb)).toLowerCase();
        cmp = sa < sb ? -1 : (sa > sb ? 1 : 0);
      } else {
        va = va == null ? 0 : va;
        vb = vb == null ? 0 : vb;
        cmp = va < vb ? -1 : (va > vb ? 1 : 0);
      }
      if (cmp !== 0) return cmp * dir;
      // stable tie-break by slug ascending
      return a.slug < b.slug ? -1 : (a.slug > b.slug ? 1 : 0);
    });
    return copy;
  }

  // ---- Board rendering ----
  var boardBody = document.getElementById('board-body');
  var boardEmpty = document.getElementById('board-empty');
  var resultCount = document.getElementById('result-count');

  function chainLabel(chains) {
    chains = chains || [];
    if (!chains.length) return '—';
    var head = chains.slice(0, 2).join(', ');
    if (chains.length > 2) head += ' +' + (chains.length - 2);
    return head;
  }

  function renderBoard() {
    var filtered = applyFilters();
    var sorted = sortRows(filtered);
    var html = '';
    sorted.forEach(function (r) {
      var pill = r.watchlist ? ' <span class="pill watch">Watchlist</span>' : '';
      var ch = r.change_7d;
      var chCls = ch > 0 ? 'pos' : (ch < 0 ? 'neg' : '');
      html += '<tr data-slug="' + esc(r.slug) + '" tabindex="0">' +
        '<td>' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' + pill +
          '<br><span class="muted">' + esc(r.slug) + '</span></td>' +
        '<td>' + (r.category ? esc(r.category) : '—') + '</td>' +
        '<td>' + esc(chainLabel(r.chains)) + '</td>' +
        '<td>' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="' + chCls + '">' + fmtPct(ch) + '</td>' +
        '<td>' + fmtAge(r.age_days) + '</td>' +
        '<td class="implied">' + fmtUsd(r.implied_value_usd) + '</td>' +
        '<td>Records no token</td>' +
        '</tr>';
    });
    boardBody.innerHTML = html;
    resultCount.textContent = sorted.length + ' of 200 shown';
    boardEmpty.style.display = sorted.length ? 'none' : '';
    updateSortClasses();
  }

  function updateSortClasses() {
    var ths = document.querySelectorAll('#board th[data-sort]');
    ths.forEach(function (th) {
      th.classList.remove('asc', 'desc');
      if (th.getAttribute('data-sort') === sortState.key) {
        th.classList.add(sortState.dir === 1 ? 'asc' : 'desc');
      }
    });
  }

  // ---- Detail view ----
  var detail = document.getElementById('detail');
  var detailBody = document.getElementById('detail-body');

  function openDetail(slug) {
    var r = rowBySlug[slug];
    if (!r) return;
    var b = r.breakdown || {};
    var pill = r.watchlist ? ' <span class="pill watch">Watchlist</span>' : '';
    var catName = r.category ? esc(r.category) : 'Uncategorised';
    var steps = (r.farm_steps || []).map(function (s) {
      return '<li>' + esc(s) + '</li>';
    }).join('');

    var html = '<h2>' + esc(r.name) + pill +
      '<br><span class="muted">' + esc(r.slug) + '</span></h2>' +
      '<p class="status">Records no token</p>' +
      '<div class="breakdown">' +
      brow('Curve base value', fmtUsd(b.baseValue)) +
      brow('Category multiplier', fmtMult(b.categoryMult) + ' · ' + catName) +
      brow('Growth multiplier', fmtMult(b.growthMult) + ' · 7d ' + fmtPct(r.change_7d)) +
      brow('Maturity multiplier', fmtMult(b.maturityMult) + ' · ' + fmtAge(r.age_days)) +
      brow('Final implied value', '<span class="amber bold">' + fmtUsd(b.impliedValue) + '</span>') +
      '</div>' +
      '<h3>Farm plan — total estimated outlay ' + fmtMoney(r.total_outlay_usd) + '</h3>' +
      '<ol class="steps">' + steps + '</ol>' +
      '<p class="note">This protocol records no token in the snapshot — that is not ' +
      'proof it has no token. Farming costs time and gas and guarantees nothing; ' +
      'never pay anyone to claim on your behalf.</p>';

    detailBody.innerHTML = html;
    detail.classList.add('open');
    detail.hidden = false;
    history.replaceState(null, '', '#detail=' + encodeURIComponent(slug));
  }

  function brow(label, val) {
    return '<div class="row"><span class="k">' + esc(label) +
      '</span><span class="v">' + val + '</span></div>';
  }

  function closeDetail() {
    detail.classList.remove('open');
    detail.hidden = true;
    history.replaceState(null, '', location.pathname + location.search);
  }

  // ---- Live view ----
  function renderLive() {
    var body = document.getElementById('live-body');
    var html = '';
    live.forEach(function (r, i) {
      var ch = r.change_7d;
      var chCls = ch > 0 ? 'pos' : (ch < 0 ? 'neg' : '');
      html += '<tr>' +
        '<td>' + (i + 1) + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span><br>' +
          '<span class="muted">' + esc(r.slug) + '</span></td>' +
        '<td>' + (r.category ? esc(r.category) : '—') + '</td>' +
        '<td>' + esc(chainLabel(r.chains)) + '</td>' +
        '<td>' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="' + chCls + '">' + fmtPct(ch) + '</td>' +
        '<td class="amber">' + fmtUsd(r.mcap_usd) + '</td>' +
        '</tr>';
    });
    body.innerHTML = html;
  }

  // ---- Methodology view ----
  function renderMethod() {
    var a = (fit.a != null) ? fit.a.toFixed(3) : '—';
    var b = (fit.b != null) ? fit.b.toFixed(3) : '—';
    var n = fit.n;
    var cv = validation.curve || {};
    var fl = validation.flat || {};

    function st(label, val) {
      return '<div class="stat"><div class="sv">' + val +
        '</div><div class="sl">' + esc(label) + '</div></div>';
    }
    function pct1(x) { return (x == null || isNaN(x)) ? '—' : x.toFixed(1) + '%'; }
    function r2(x) { return (x == null || isNaN(x)) ? '—' : x.toFixed(3); }

    // Honest comparison wording derived from numbers.
    var compare;
    if (cv.meanApe != null && fl.meanApe != null && cv.meanApe < fl.meanApe) {
      compare = 'On this held-out split the curve beats the flat 0.25×TVL baseline ' +
        'on mean error, but not necessarily on median error — read both before trusting it.';
    } else {
      compare = 'On this held-out split the flat 0.25×TVL baseline is slightly ahead, ' +
        'so the curve\u2019s edge is not proven here — treat the implied values with care.';
    }

    var html =
      '<h3>The size curve</h3>' +
      '<p>We fit log10(market cap) = a + b·log10(TVL) by least squares over the ' +
      esc(n) + ' token-bearing protocols in the snapshot, giving a = ' + a +
      ' and b = ' + b + '. Each category\u2019s mean log-residual is shrunk toward zero ' +
      'by a factor n/(n+8) and the resulting multiplier is capped to the range ' +
      '[0.25x, 4x]. A growth multiplier is derived from the 7-day TVL change and a ' +
      'maturity multiplier from days listed. Implied value = curve base × category × ' +
      'growth × maturity, rounded to whole dollars.</p>' +

      '<h3>Held-out validation</h3>' +
      '<div class="stats">' +
      st('Curve median APE', pct1(cv.medianApe)) +
      st('Curve mean APE', pct1(cv.meanApe)) +
      st('Curve log R²', r2(cv.logR2)) +
      st('Flat median APE', pct1(fl.medianApe)) +
      st('Flat mean APE', pct1(fl.meanApe)) +
      st('Flat log R²', r2(fl.logR2)) +
      '</div>' +
      '<p>Held out: ' + esc(validation.heldOutN) + ' of ' +
      esc((validation.heldOutN || 0) + (validation.trainN || 0)) +
      ' token protocols (hash split).</p>' +
      '<p>' + compare + '</p>' +

      '<h3>Farm-plan costing</h3>' +
      '<p>Capital tiers scale with TVL ($250 / $150 / $100 / $50) and hold days with ' +
      'age (60 / 45 / 30). Gas per transaction is an estimate keyed to the first chain: ' +
      'Ethereum $8, Arbitrum $0.60, Optimism $0.50, Base $0.40, Polygon $0.10, BSC $0.30, ' +
      'Solana $0.05, Avalanche $0.50, zkSync Era $0.50, Linea $0.40, Blast $0.40, ' +
      'Scroll $0.40, Mantle $0.30, other $1.00. Total outlay = capital + gas.</p>' +

      '<h3>What this is not</h3>' +
      '<p>Implied values are estimates derived from the snapshot\u2019s own figures, not ' +
      'predictions of a launch. "Records no token" means the snapshot\u2019s record carries ' +
      'no token — it is not proof that none exists.</p>';

    document.getElementById('method-body').innerHTML = html;
  }

  // ---- Tabs ----
  var tabMap = {
    'tab-board': 'view-board',
    'tab-live': 'view-live',
    'tab-method': 'view-method'
  };

  function setTab(tabId) {
    Object.keys(tabMap).forEach(function (t) {
      var tab = document.getElementById(t);
      var view = document.getElementById(tabMap[t]);
      var on = (t === tabId);
      tab.classList.toggle('active', on);
      view.hidden = !on;
    });
  }

  // ---- Hash / deep-linking ----
  function applyHash() {
    var h = location.hash.replace(/^#/, '');
    if (!h) return;
    if (h.indexOf('detail=') === 0) {
      var slug = decodeURIComponent(h.slice(7));
      if (rowBySlug[slug]) openDetail(slug);
      return;
    }
    if (h.indexOf('filter=') === 0) {
      var f = h.slice(7);
      if (f === 'watchlist') {
        document.getElementById('f-watch').checked = true;
        renderBoard();
      } else if (f.indexOf('category:') === 0) {
        var name = decodeURIComponent(f.slice(9));
        fCat.value = name;
        renderBoard();
      }
    }
  }

  // ---- Wiring ----
  ['q', 'f-min-tvl'].forEach(function (id) {
    document.getElementById(id).addEventListener('input', renderBoard);
  });
  [fCat, fChain, document.getElementById('f-watch')].forEach(function (el) {
    el.addEventListener('change', renderBoard);
  });

  document.querySelectorAll('#board th[data-sort]').forEach(function (th) {
    th.addEventListener('click', function () {
      var key = th.getAttribute('data-sort');
      if (sortState.key === key) {
        sortState.dir = -sortState.dir;
      } else {
        sortState.key = key;
        sortState.dir = (key === 'implied_value_usd' || key === 'tvl_usd') ? -1 : 1;
      }
      renderBoard();
    });
  });

  boardBody.addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]');
    if (tr) openDetail(tr.getAttribute('data-slug'));
  });
  boardBody.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var tr = e.target.closest('tr[data-slug]');
    if (tr) openDetail(tr.getAttribute('data-slug'));
  });

  document.getElementById('detail-close').addEventListener('click', closeDetail);
  detail.addEventListener('click', function (e) {
    if (e.target === detail) closeDetail();  // backdrop click
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && detail.classList.contains('open')) closeDetail();
  });

  Object.keys(tabMap).forEach(function (t) {
    document.getElementById(t).addEventListener('click', function () { setTab(t); });
  });

  window.addEventListener('hashchange', applyHash);

  // ---- Initial render ----
  detail.hidden = true;
  setTab('tab-board');
  renderBoard();
  renderLive();
  renderMethod();
  applyHash();
})();
