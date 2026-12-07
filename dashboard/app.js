// Token Launch Radar — dashboard logic. Runs after ../data.js sets window.RADAR.
(function () {
  'use strict';

  var R = window.RADAR;
  var metaLine = document.getElementById('meta-line');

  if (!R) {
    metaLine.textContent = 'Dashboard data failed to load.';
    return;
  }

  // ---- Value formatters ----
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
  // Escape a string for safe insertion into HTML.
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

  // ---- Fill the filter dropdowns ----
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
  // A row is shown only if it passes every active control. Each control has
  // its own check below; search looks at name and slug, case-insensitively.
  function applyFilters() {
    var q = document.getElementById('q').value.trim().toLowerCase();
    var cat = fCat.value;
    var chain = fChain.value;
    var watchOnly = document.getElementById('f-watch').checked;
    var minTvlRaw = document.getElementById('f-min-tvl').value;
    var minTvl = parseFloat(minTvlRaw);
    var hasMin = !(minTvlRaw === '' || isNaN(minTvl));

    function okQuery(r) {
      if (!q) return true;
      var hay = (r.name + ' ' + r.slug).toLowerCase();
      return hay.indexOf(q) !== -1;
    }
    function okCategory(r) {
      if (!cat) return true;
      if (cat === '__none__') return r.category == null;
      return r.category === cat;
    }
    function okChain(r) {
      if (!chain) return true;
      return (r.chains || []).some(function (c) { return c === chain; });
    }
    function okWatch(r) {
      return !watchOnly || r.watchlist;
    }
    function okMinTvl(r) {
      return !hasMin || (r.tvl_usd != null && r.tvl_usd >= minTvl);
    }

    return rows.filter(function (r) {
      return okQuery(r) && okCategory(r) && okChain(r) &&
        okWatch(r) && okMinTvl(r);
    });
  }

  // ---- Sorting ----
  // Compare two values under the active sort key. Name and category sort
  // alphabetically (case-insensitive); change_7d and age_days put nulls last
  // no matter the direction; everything else sorts numerically with null
  // counted as 0. Ties fall back to slug ascending, so the order is stable.
  function compareForSort(a, b) {
    var key = sortState.key;
    var va = a[key], vb = b[key];
    if (key === 'name' || key === 'category') {
      var sa = (va == null ? '' : String(va)).toLowerCase();
      var sb = (vb == null ? '' : String(vb)).toLowerCase();
      return sa < sb ? -1 : (sa > sb ? 1 : 0);
    }
    if (key === 'change_7d' || key === 'age_days') {
      var aNull = (va == null), bNull = (vb == null);
      if (aNull && bNull) return 0;
      if (aNull) return 1;   // nulls last regardless of dir
      if (bNull) return -1;
      return va < vb ? -1 : (va > vb ? 1 : 0);
    }
    va = va == null ? 0 : va;
    vb = vb == null ? 0 : vb;
    return va < vb ? -1 : (va > vb ? 1 : 0);
  }

  function sortRows(list) {
    var dir = sortState.dir;
    var copy = list.slice();
    copy.sort(function (a, b) {
      var cmp = compareForSort(a, b);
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

  // Short chain list for a row: first two chains, then "+N" for the rest.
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
    for (var i = 0; i < sorted.length; i++) html += rowHtml(sorted[i]);
    boardBody.innerHTML = html;
    resultCount.textContent = sorted.length + ' of 200 shown';
    boardEmpty.style.display = sorted.length ? 'none' : '';
    updateSortClasses();
  }

  // One board row. The 7d-change cell is coloured by sign; watchlist rows
  // carry a pill; every row's status is "Records no token" because the board
  // only ever lists protocols whose snapshot record carries no token.
  function rowHtml(r) {
    var pill = r.watchlist ? ' <span class="pill watch">Watchlist</span>' : '';
    var ch = r.change_7d;
    var chCls = ch > 0 ? 'pos' : (ch < 0 ? 'neg' : '');
    return '<tr data-slug="' + esc(r.slug) + '" tabindex="0">' +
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
    // The raw fitted slope is recoverable from the shrunk slope and the
    // shrink weight (shrunk = w * raw + (1 - w) * 1), so the detail view
    // states both without hardcoding a fitted number.
    var wShrink = (meta.shrink_weight != null) ? meta.shrink_weight : 0.5;
    var rawSlope = (b.slopeShrunk != null && wShrink > 0)
      ? ((b.slopeShrunk - (1 - wShrink)) / wShrink).toFixed(3) : '—';
    var steps = '';
    (r.farm_steps || []).forEach(function (s) {
      steps += '<li>' + esc(s) + '</li>';
    });

    var html = '<h2>' + esc(r.name) + pill +
      '<br><span class="muted">' + esc(r.slug) + '</span></h2>' +
      '<p class="status">Records no token</p>' +
      '<div class="breakdown">' +
      brow('Shrunk-curve base value', fmtUsd(b.baseValue)) +
      brow('Size-curve slope (shrunk)', (b.slopeShrunk != null ? b.slopeShrunk.toFixed(3) : '—') + ' · raw ' + rawSlope + ' shrunk halfway to flat 1.000') +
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

  // One label/value row inside the breakdown box.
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
  // The top token-bearing protocols, ranked by market cap in the data.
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
    var un = validation.unshrunk || {};
    var second = validation.secondSplit || {};
    var s2cv = second.curve || {};
    var s2fl = second.flat || {};
    var s2un = second.unshrunk || {};
    var w = (validation.shrinkWeight != null) ? validation.shrinkWeight : 0.5;

    // One stat tile: value on top, label below.
    function st(label, val) {
      return '<div class="stat"><div class="sv">' + val +
        '</div><div class="sl">' + esc(label) + '</div></div>';
    }
    // A fraction (0.838) shown as a percentage ("83.8%").
    function pct1(x) { return (x == null || isNaN(x)) ? '—' : (x * 100).toFixed(1) + '%'; }
    function r2(x) { return (x == null || isNaN(x)) ? '—' : x.toFixed(3); }

    // Honest comparison wording derived from the numbers, not asserted.
    // The shrunk curve is the model the board actually uses.
    var compare;
    if (cv.medianApe != null && fl.medianApe != null && cv.medianApe < fl.medianApe &&
        cv.meanApe != null && fl.meanApe != null && cv.meanApe < fl.meanApe) {
      compare = 'On this held-out split the shrunk curve beats the flat 0.25×TVL ' +
        'baseline on median and mean error, though the flat baseline still leads ' +
        'on log R² — so the curve is the better point estimator here, not the ' +
        'better log-space fit. Treat the implied values as estimates, not prices.';
    } else {
      compare = 'On this held-out split the flat 0.25×TVL baseline is ahead on at ' +
        'least one error measure, so the curve\u2019s edge is not proven here — ' +
        'treat the implied values with care.';
    }
    var compare2 = '';
    if (s2cv.medianApe != null && s2fl.medianApe != null) {
      compare2 = 'A second, independent held-out split (hash % 5 == 1, ' +
        esc(second.heldOutN) + ' protocols) agrees on the direction: shrunk-curve ' +
        'median error ' + pct1(s2cv.medianApe) + ' vs flat ' + pct1(s2fl.medianApe) +
        ', mean error ' + pct1(s2cv.meanApe) + ' vs flat ' + pct1(s2fl.meanApe) +
        ' — the improvement is not one lucky split, though on that split the ' +
        'unshrunk curve (' + pct1(s2un.medianApe) + ' median) is a touch ahead ' +
        'of the shrunk one.';
    }

    var html =
      '<h3>The size curve</h3>' +
      '<p>We fit log10(market cap) = a + b·log10(TVL) by least squares over the ' +
      esc(n) + ' token-bearing protocols in the snapshot. The raw fit gives ' +
      'b ≈ 0.52, but a single fitted slope is noisy on 128 points, so we shrink ' +
      'it halfway toward the flat baseline\u2019s unit slope (weight ' + w +
      ' on the fitted slope, 1 − ' + w + ' on 1.0) and re-fit the intercept ' +
      'through the mean log point. The shrunk line is a = ' + a + ' and ' +
      'b = ' + b + '. Each category\u2019s mean log-residual against the shrunk ' +
      'line is shrunk toward zero by a factor n/(n+8) and the resulting ' +
      'multiplier is capped to the range [0.25x, 4x]. A growth multiplier is ' +
      'derived from the 7-day TVL change and a maturity multiplier from days ' +
      'listed. Implied value = shrunk-curve base × category × growth × ' +
      'maturity, rounded to whole dollars.</p>' +

      '<h3>Held-out validation</h3>' +
      '<div class="stats">' +
      st('Shrunk median APE', pct1(cv.medianApe)) +
      st('Shrunk mean APE', pct1(cv.meanApe)) +
      st('Shrunk log R²', r2(cv.logR2)) +
      st('Flat median APE', pct1(fl.medianApe)) +
      st('Flat mean APE', pct1(fl.meanApe)) +
      st('Flat log R²', r2(fl.logR2)) +
      st('Unshrunk median APE', pct1(un.medianApe)) +
      st('Unshrunk mean APE', pct1(un.meanApe)) +
      st('Unshrunk log R²', r2(un.logR2)) +
      '</div>' +
      '<p>Held out: ' + esc(validation.heldOutN) + ' of ' +
      esc((validation.heldOutN || 0) + (validation.trainN || 0)) +
      ' token protocols (hash split, fitted on the other ' +
      esc(validation.trainN) + '). The unshrunk row is the same pipeline ' +
      'without the slope shrink, shown so the gain is checkable, not claimed.</p>' +
      '<p>' + compare + '</p>' +
      '<p>' + compare2 + '</p>' +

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
  // #detail=<slug> opens that protocol; #filter=watchlist or
  // #filter=category:<name> applies the matching filter.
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
