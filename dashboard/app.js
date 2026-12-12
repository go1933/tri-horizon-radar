// Tri-horizon token radar dashboard. Static, no network: renders window.RADAR from ../data.js.
// Views: board (default), detail (one row), farm (FARM verdicts at the $5k ticket).
(function () {
  var D = window.RADAR;
  var E = D.evidence;
  var main = document.getElementById('board');
  var state = { view: 'board', query: '', verdict: 'ALL', slug: null };
  if (window.__SHOT_VIEW === 'detail') { state.view = 'detail'; state.slug = D.rows[0].slug; }
  if (window.__SHOT_VIEW === 'farm') { state.verdict = 'FARM'; }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(v) {
    var a = Math.abs(v);
    if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(v / 1e3) + 'K';
    return '$' + Math.round(v);
  }
  function pct(v) { return Math.round(v * 100) + '%'; }
  function age(v) {
    if (v == null) return '—';
    return v >= 365 ? (v / 365).toFixed(1) + 'y' : v + 'd';
  }
  function chg(v) {
    if (v == null) return '—';
    var cls = v >= 0 ? 'pos' : 'neg';
    return '<span class="' + cls + '">' + (v >= 0 ? '+' : '') + v.toFixed(1) + '%</span>';
  }
  function perHour(v) {
    return '<span class="' + (v >= 20 ? 'pos' : v > 0 ? '' : 'neg') + '">$' + v.toFixed(0) + '</span>';
  }
  // Same farm math as lib/model.ts farmQuote, for the detail sensitivity grid.
  function farmNetPerHour(tvl, implied24, ticket, dropShare) {
    var pool = dropShare * implied24;
    var share = Math.min(0.001, ticket / (0.25 * tvl + ticket));
    var net = pool * share - (42 + 0.045 * ticket * 12 / 52);
    return net / 3;
  }

  function header() {
    return '<div class="top"><div class="brand"><i></i>TRI-HORIZON TOKEN RADAR</div>' +
      '<div class="meta">Snapshot ' + esc(D.as_of) + ' · DefiLlama protocol index · model ' + esc(D.model_version) + '</div></div>';
  }

  function kpis() {
    var odds = D.rows.map(function (r) { return r.odds_24mo; }).sort(function (a, b) { return a - b; });
    var median = odds[Math.floor(odds.length / 2)];
    var cards = [
      [D.board_size, 'pre-token rows ranked'],
      [D.watchlist_size + ' / ' + D.watchlist_size, 'watchlist covered'],
      [money(D.total_implied_24mo), 'total implied value, 24mo'],
      [E.farm_now_5k, 'FARM verdicts at $5k ticket'],
      [pct(median), 'median token share, 24mo peers'],
    ];
    return '<div class="kpis">' + cards.map(function (c) {
      return '<div class="kpi"><div class="v">' + c[0] + '</div><div class="k">' + c[1] + '</div></div>';
    }).join('') + '</div>';
  }

  function strip() {
    var a = E.accounting;
    return '<div class="strip">All <b>' + a.total + '</b> snapshot protocols accounted for: <b>' + a.board +
      '</b> ranked here + <b>' + a.pre_token_excluded + '</b> pre-token set aside (bridges, wrappers, receipt-token staking, chains, indexes, versioned pools) + <b>' +
      a.live_non_cex + '</b> already live with a token + <b>' + a.cex + '</b> exchanges. ' +
      'Reconcile slug by slug in the <a href="../ledger.csv" download="ledger.csv">full ledger (CSV)</a>. ' +
      'Board checksum <b>' + E.board_checksum + '</b>, ranks monotone, token share monotone across age horizons on every row.</div>';
  }

  function evidence() {
    var c = E.curve;
    var curve = '<div class="box"><h3>Value if it launches — size curve</h3><table>' +
      '<tr><td>Huber fit ln(mcap) = a + b·ln(TVL)</td><td>a ' + c.a + ' · b ' + c.b + '</td></tr>' +
      '<tr><td>Tokened peers fitted</td><td>' + c.peers + '</td></tr>' +
      '<tr><td>Median miss, leave-one-out</td><td>×' + c.loo_miss + '</td></tr>' +
      '<tr><td>Median miss, walk-forward</td><td>×' + c.walk_forward_miss + '</td></tr>' +
      '<tr><td>Median miss, flat multiple</td><td>×' + c.flat_miss + '</td></tr></table></div>';
    var rows = [['12mo', '12 months'], ['24mo', '24 months'], ['ever', 'Ever']].map(function (h) {
      var o = E.odds[h[0]];
      return '<tr><td>' + h[1] + '</td><td>' + o.peers + '</td><td>' + pct(o.base_rate) + '</td><td>' +
        o.brier + '</td><td>' + o.auc + '</td></tr>';
    }).join('');
    var odds = '<div class="box"><h3>Token prevalence by age horizon — held-out (5-fold)</h3><table>' +
      '<tr><th>Horizon</th><th>Peers</th><th>Base rate</th><th>Brier</th><th>AUC</th></tr>' + rows +
      '</table><div class="range">Label: carries a token today, among peers at least that old; features are today\'s record, so AUC partly reflects life after launch. Placebo AUC ' + E.placebo_auc_24mo + '.</div></div>';
    var cal = E.calibration_24mo.filter(function (b) { return b.n > 0; }).map(function (b) {
      return '<tr><td>' + b.bin + '</td><td>' + pct(b.predicted) + '</td><td>' + pct(b.observed) + '</td><td>' + b.n + '</td></tr>';
    }).join('');
    var calib = '<div class="box"><h3>24-month calibration — held-out predictions</h3><table>' +
      '<tr><th>Predicted bin</th><th>Predicted</th><th>Observed</th><th>n</th></tr>' + cal + '</table></div>';
    return '<div class="ev">' + curve + odds + calib + '</div>';
  }

  function boardTable() {
    var q = state.query.toLowerCase();
    var rows = D.rows.filter(function (r) {
      if (state.verdict !== 'ALL' && r.farm.ticket_5000.verdict !== state.verdict) return false;
      if (!q) return true;
      return (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) >= 0;
    });
    var body = rows.map(function (r) {
      return '<tr class="row" data-slug="' + esc(r.slug) + '">' +
        '<td class="l"><b>' + r.rank + '</b> <span class="range">' + r.rank_p5 + '–' + r.rank_p95 + '</span></td>' +
        '<td class="l"><span class="pname">' + esc(r.name) + '</span>' + (r.watchlist ? '<span class="tag">WATCHLIST</span>' : '') +
        '<div class="psub">' + esc(r.category || '') + ' · ' + esc(r.chains.slice(0, 3).join(', ')) + '</div></td>' +
        '<td>' + money(r.tvl_usd) + '</td><td>' + chg(r.change_7d) + '</td><td>' + age(r.age_days) + '</td>' +
        '<td class="odds">' + pct(r.odds_12mo) + ' / <b>' + pct(r.odds_24mo) + '</b> / ' + pct(r.odds_ever) + '</td>' +
        '<td>' + money(r.launch_value_usd) + '</td>' +
        '<td><b>' + money(r.implied_value_usd) + '</b><div class="range">' + money(r.implied_p25_usd) + '–' + money(r.implied_p75_usd) + '</div></td>' +
        '<td><span class="pill ' + r.farm.ticket_5000.verdict + '">' + r.farm.ticket_5000.verdict + '</span></td>' +
        '<td>' + perHour(r.farm.ticket_1000.net_per_hour) + '</td>' +
        '<td>' + perHour(r.farm.ticket_5000.net_per_hour) + '</td>' +
        '<td>' + perHour(r.farm.ticket_25000.net_per_hour) + '</td></tr>';
    }).join('');
    return '<div class="controls"><input id="q" type="search" placeholder="Search name, category or chain" value="' + esc(state.query) + '">' +
      ['ALL', 'FARM', 'THIN', 'SKIP'].map(function (v) {
        return '<button class="btn' + (state.verdict === v ? ' on' : '') + '" data-verdict="' + v + '">' +
          (v === 'ALL' ? 'All verdicts' : v + ' at $5k') + '</button>';
      }).join('') +
      '<span class="count">' + rows.length + ' rows shown · click a row for its detail</span></div>' +
      '<div class="tbl"><table class="board"><thead><tr>' +
      '<th class="l"># · 90% range</th><th class="l">Protocol</th><th>TVL</th><th>7d</th><th>Age</th>' +
      '<th>Token share 12mo / 24mo / ever</th><th>If it launches</th><th>Implied 24mo · P25–P75</th>' +
      '<th>Verdict $5k</th><th>Net/hr $1k</th><th>Net/hr $5k</th><th>Net/hr $25k</th>' +
      '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  function detail(r) {
    var horizons = [['12 months', r.odds_12mo], ['24 months', r.odds_24mo], ['Ever', r.odds_ever]];
    var oddsRows = horizons.map(function (h) {
      return '<tr><td>' + h[0] + '</td><td><div class="bar"><i style="width:' + Math.round(h[1] * 100) + '%"></i></div></td>' +
        '<td><b>' + pct(h[1]) + '</b></td><td>' + money(r.launch_value_usd * h[1]) + '</td></tr>';
    }).join('');
    var sens = [1000, 5000, 25000].map(function (t) {
      return '<tr><td>$' + (t / 1000) + 'k ticket</td>' + [0.03, 0.06, 0.10].map(function (s) {
        return '<td>' + perHour(farmNetPerHour(r.tvl_usd, r.implied_value_usd, t, s)) + '/hr</td>';
      }).join('') + '</tr>';
    }).join('');
    return '<button class="btn back" id="back">← Back to the board</button>' +
      '<div class="detail"><h2>#' + r.rank + ' ' + esc(r.name) + (r.watchlist ? '<span class="tag">WATCHLIST</span>' : '') + '</h2>' +
      '<div class="psub">' + esc(r.category || '') + ' · ' + esc(r.chains.join(', ')) + ' · TVL ' + money(r.tvl_usd) +
      ' · age ' + age(r.age_days) + ' · rank 90% range ' + r.rank_p5 + '–' + r.rank_p95 + ' (200 bootstrap refits)</div>' +
      '<div class="dgrid"><div><h3>Prevalence reconciliation — one protocol, three age horizons</h3>' +
      '<table><tr><th>Peer age horizon</th><th></th><th>Token share</th><th>Implied value</th></tr>' + oddsRows + '</table>' +
      '<p class="range">Launch value if it tokenizes: <b>' + money(r.launch_value_usd) + '</b> (size curve at this TVL). ' +
      'Headline implied (24mo) <b>' + money(r.implied_value_usd) + '</b>, bootstrap P25–P75 ' +
      money(r.implied_p25_usd) + '–' + money(r.implied_p75_usd) + ' (parameter uncertainty only, not model error). ' +
      'Each share is the modeled prevalence of a token today among peers at least that old with this record — ' +
      'not a launch forecast. The three fits are reconciled monotone, so the 24-month headline is their middle value.</p></div>' +
      '<div><h3>Farm sensitivity — net $/hour by ticket and drop share</h3>' +
      '<table><tr><th></th><th>Drop 3%</th><th>Drop 6%</th><th>Drop 10%</th></tr>' + sens + '</table>' +
      '<p class="range">Pool = drop share of 24-month implied value; share pro-rata against farming capital ' +
      'at 25% of TVL, capped at 0.1% of the pool; cash costs $42 gas + 4.5% T-bill carry over 12 weeks, net per hour over 3 hours of work. ' +
      'Verdict at $5k / 6%: <span class="pill ' + r.farm.ticket_5000.verdict + '">' + r.farm.ticket_5000.verdict + '</span></p></div></div>' +
      '<h3 style="margin-top:16px">Farm plan</h3><ol class="steps">' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol></div>';
  }

  function footer() {
    return '<p class="foot">Method, stated so it can be checked: launch value is a Huber size curve on the ' +
      E.curve.peers + ' tokened peers (walk-forward: trained on the oldest 70% by listing date, tested on the rest; flat = median mcap/TVL). ' +
      'Token share is a ridge logistic fit (log TVL, 7-day growth, age, chain count, smoothed category and chain token-share encodings, leave-one-out) per age horizon on dated peers at least that old, ' +
      'label = carries a token today, validated 5-fold held-out and reconciled monotone per row; implied value is launch value × share, ' +
      'ranked on the 24-month horizon; rank and implied ranges are 200 seeded bootstrap refits (parameter uncertainty only). ' +
      'Estimates from one snapshot (' + esc(D.as_of) + '), never a promise. The dashboard is static and reads no network.</p>';
  }

  function render() {
    var html = header();
    if (state.view === 'detail') {
      var r = D.rows.filter(function (x) { return x.slug === state.slug; })[0] || D.rows[0];
      html += detail(r) + footer();
    } else {
      html += '<h1>' + D.board_size + ' pre-token protocols, token prevalence at three age horizons</h1>' +
        '<p class="lede">Every row shows the modeled share of peers <b>at least 12 months / 24 months / any age</b> that ' +
        'carry a token today, given this record — an age-conditioned prevalence, not a launch forecast. The horizon is where ' +
        'radars disagree, so all three are printed. <b>Implied value = launch value × token share</b>, ranked on 24 months. ' +
        'Farm verdicts net gas and T-bill carry per hour of work at three tickets in one table.</p>' +
        kpis() + strip() + evidence() + boardTable() + footer();
    }
    main.innerHTML = html;
    main.setAttribute('aria-busy', 'false');
    var q = document.getElementById('q');
    if (q) q.addEventListener('input', function () {
      state.query = q.value;
      var pos = q.selectionStart;
      render();
      var q2 = document.getElementById('q');
      q2.focus();
      q2.setSelectionRange(pos, pos);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-verdict]'), function (b) {
      b.addEventListener('click', function () { state.verdict = b.getAttribute('data-verdict'); render(); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('tr.row'), function (tr) {
      tr.addEventListener('click', function () {
        state.slug = tr.getAttribute('data-slug');
        state.view = 'detail';
        render();
        window.scrollTo(0, 0);
      });
    });
    var back = document.getElementById('back');
    if (back) back.addEventListener('click', function () { state.view = 'board'; render(); });
  }
  render();
})();
