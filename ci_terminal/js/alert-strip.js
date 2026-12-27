/* CI://TERMINAL — Objective Featured Disclosure Alert Strip
 * Pulls /api/dashboard (featured_alerts + KPIs) and lets users focus any
 * alert directly inside the terminal (polbook + focuschart + holders).
 */
window.GMT = window.GMT || {};
(function (G) {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtMoney(n) {
    if (n == null || isNaN(Number(n))) return "—";
    var v = Math.abs(Number(n));
    var sign = Number(n) < 0 ? "-" : "";
    if (v >= 1e9) return sign + "$" + (v / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
    if (v >= 1e6) return sign + "$" + (v / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (v >= 1e3) return sign + "$" + (v / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
    return sign + "$" + Math.round(v).toLocaleString("en-US");
  }

  function fmtRange(t) {
    if (t.amount && String(t.amount).trim()) {
      return String(t.amount).replace(/\$1,000,001/g, "$1M").replace(/\$5,000,000/g, "$5M")
        .replace(/\$1,001/g, "$1K").replace(/\$15,000/g, "$15K")
        .replace(/\$15,001/g, "$15K").replace(/\$50,000/g, "$50K")
        .replace(/\$50,001/g, "$50K").replace(/\$100,000/g, "$100K")
        .replace(/\$100,001/g, "$100K").replace(/\$250,000/g, "$250K")
        .replace(/\$250,001/g, "$250K").replace(/\$500,000/g, "$500K")
        .replace(/\$500,001/g, "$500K").replace(/\s*-\s*/g, "–");
    }
    if (t.amount_min != null && t.amount_max != null && t.amount_min !== t.amount_max) {
      return fmtMoney(t.amount_min) + "–" + fmtMoney(t.amount_max);
    }
    return fmtMoney(t.amount_max || t.amount_min);
  }

  function sideInfo(tx, hint) {
    var s = String(tx || "").toLowerCase();
    if (s.indexOf("exch") >= 0) return { cls: "exch", label: "EXCH", title: "Exchange / swap" };
    if (s.indexOf("buy") >= 0 || s.indexOf("purch") >= 0) {
      if (hint === "new_2y") return { cls: "buy", label: "BUY · NEW 2Y", title: "First seen in 2-year history (not guaranteed brand new)" };
      if (hint === "add") return { cls: "buy", label: "BUY · ADD", title: "Repeat trade in this ticker within 2-year history" };
      return { cls: "buy", label: "BUY", title: "Purchase disclosure" };
    }
    if (hint === "partial_exit") return { cls: "sell", label: "SELL · PART", title: "Partial sale (reduced long position, not a short)" };
    if (hint === "full_exit") return { cls: "sell", label: "SELL · FULL", title: "Full sale (closed long position, not a short)" };
    return { cls: "sell", label: "SELL", title: "Sale of long position (not necessarily a short)" };
  }

  function tagInfo(tag) {
    var k = String(tag || "routine").toLowerCase().replace(/\s+/g, "_");
    if (k === "high_alert") return { cls: "high_alert", label: "HIGH ALERT" };
    if (k === "suspicious") return { cls: "suspicious", label: "SUSPICIOUS" };
    if (k === "noteworthy") return { cls: "noteworthy", label: "NOTEWORTHY" };
    return { cls: "routine", label: "ROUTINE" };
  }

  function focusTrade(t) {
    if (!t || !G.app) return;
    var p = G.state && G.state.prefs;
    if (!p) return;
    if (t.ticker) {
      p.focus = t.ticker;
      p.focusTicker = t.ticker;
    }
    if (t.representative) p.focusPolitician = t.representative;
    p.focusTradeDate = t.transaction_date || null;
    p.focusTradePrice = null;
    if (t.transaction_type) {
      var raw = String(t.transaction_type).toLowerCase();
      p.focusTradeType = (raw.indexOf("buy") >= 0 || raw.indexOf("purch") >= 0) ? "BUY" : "SELL";
    } else {
      p.focusTradeType = null;
    }
    G.app.savePrefs();
    if (typeof G.app.onCongressFocus === "function") {
      G.app.onCongressFocus();
    } else if (typeof G.app.renderAll === "function") {
      G.app.renderAll();
    }
  }

  function renderStrip(data) {
    var root = document.getElementById("alert-strip");
    if (!root) return;
    if (!data) {
      root.innerHTML = '<div class="as-empty">ALERT FEED UNAVAILABLE</div>';
      return;
    }

    var alerts = (data.featured_alerts && data.featured_alerts.length)
      ? data.featured_alerts
      : (data.recent_trades || []).slice(0, 4);

    if (!alerts.length) {
      root.innerHTML = '<div class="as-empty">NO DISCLOSURE ALERTS</div>';
      return;
    }

    var lead = alerts[0];
    var rest = alerts.slice(1, 4);
    var lSide = sideInfo(lead.transaction_type, lead.position_hint);
    var lTag = tagInfo(lead.tag);
    var lLate = lead.lag_days != null && lead.lag_days > 45;
    var lChamber = lead.chamber ? String(lead.chamber).charAt(0).toUpperCase() : "";
    var lParty = lead.party ? String(lead.party).toUpperCase() : "";
    var pCls = lParty === "D" ? "party-d" : (lParty === "R" ? "party-r" : "party-i");

    var html = [];
    html.push(
      '<button type="button" class="as-lead sev-' + lTag.cls + '" data-idx="0" title="Focus ' +
      esc(lead.representative) + ' / ' + esc(lead.ticker) + '">',
      '  <span class="as-kicker">ALERT</span>',
      '  <span class="as-tag ' + lTag.cls + '">' + lTag.label + ' ' + esc(lead.score || 0) + '</span>',
      '  <span class="as-who">',
      '    <strong class="as-member">' + esc(lead.representative || "Unknown") + '</strong>',
      '    <span class="' + pCls + '">(' + esc(lParty || "?") + (lChamber ? "·" + esc(lChamber) : "") + ')</span>',
      '  </span>',
      '  <span class="as-side ' + lSide.cls + '" title="' + esc(lSide.title) + '">' + lSide.label + '</span>',
      '  <span class="as-tkr">' + esc(lead.ticker || "—") + '</span>',
      '  <span class="as-amt num">' + esc(fmtRange(lead)) + '</span>',
      '  <span class="as-date num">' + esc(lead.notification_date || lead.transaction_date || "—") + '</span>',
      (lLate ? '  <span class="as-late num">+' + esc(lead.lag_days) + 'd LATE</span>' : ''),
      '</button>'
    );

    html.push('<div class="as-pills">');
    for (var i = 0; i < rest.length; i++) {
      var t = rest[i];
      var s = sideInfo(t.transaction_type, t.position_hint);
      var tg = tagInfo(t.tag);
      var shortName = String(t.representative || "Unknown").split(/\s+/).slice(-1)[0];
      html.push(
        '<button type="button" class="as-pill sev-' + tg.cls + '" data-idx="' + (i + 1) + '" title="' +
        esc(t.representative) + ' ' + s.label + ' ' + esc(t.ticker) + ' ' + esc(fmtRange(t)) + ' — ' + esc(s.title) + '">',
        '  <span class="as-pill-name">' + esc(shortName) + '</span>',
        '  <span class="as-side sm ' + s.cls + '">' + esc(s.label.split(" ")[0]) + '</span>',
        '  <span class="as-pill-tkr">' + esc(t.ticker || "—") + '</span>',
        '  <span class="as-pill-amt num">' + esc(fmtRange(t)) + '</span>',
        '</button>'
      );
    }
    html.push('</div>');

    html.push(
      '<div class="as-right">',
      '  <span class="as-kpi num" title="Total disclosures in SQLite"><b>' + Number(data.total_trades || 0).toLocaleString("en-US") + '</b> TR</span>',
      '  <span class="as-kpi num susp" title="Suspicious & high alerts"><b>' + Number((data.suspicious_count || 0) + (data.high_alert_count || 0)).toLocaleString("en-US") + '</b> ALERT</span>',
      '  <button type="button" class="as-btn" id="as-refresh" title="Refresh alerts & disclosures">↻ SYNC</button>',
      '</div>'
    );

    root.innerHTML = html.join("");

    var btns = root.querySelectorAll("[data-idx]");
    btns.forEach(function (b) {
      b.addEventListener("click", function () {
        var idx = Number(b.getAttribute("data-idx"));
        if (alerts[idx]) focusTrade(alerts[idx]);
      });
    });

    var refBtn = document.getElementById("as-refresh");
    if (refBtn) {
      refBtn.addEventListener("click", function () {
        refBtn.disabled = true;
        refBtn.textContent = "…";
        Promise.all([
          loadAlertStrip(),
          G.app && typeof G.app.loadCongressWire === "function"
            ? G.app.loadCongressWire().catch(function () {})
            : Promise.resolve()
        ]).finally(function () {
          refBtn.disabled = false;
          refBtn.textContent = "↻ SYNC";
        });
      });
    }
  }

  function loadAlertStrip() {
    var root = document.getElementById("alert-strip");
    if (!root || location.protocol === "file:") return Promise.resolve();
    var isStaticHost = /\.vercel\.app$/i.test(location.hostname || "");
    var first = isStaticHost ? fetch("snapshot/dashboard.json") : fetch("/api/dashboard");
    return first
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .catch(function () {
        return fetch("snapshot/dashboard.json").then(function (r) {
          if (!r.ok) throw new Error("Snapshot HTTP " + r.status);
          return r.json();
        });
      })
      .then(function (data) { renderStrip(data); })
      .catch(function () { renderStrip(null); });
  }

  G.alertStrip = { load: loadAlertStrip };
  document.addEventListener("DOMContentLoaded", function () {
    loadAlertStrip();
    setInterval(loadAlertStrip, 180000);
  });
})(window.GMT);
