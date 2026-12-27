/* CI://TERMINAL data architecture:
   1) LIVE MARKET  — yfinance via /api/terminal/dataset
   2) LIVE CONGRESS — SQLite disclosures via /api/terminal/congress/*
   3) DEMO adapters — bundled fixtures (market + congress)
   Independent fallback: market can be LIVE while congress is DEMO and vice-versa. */
window.GMT = window.GMT || {};
(function (G) {
  "use strict";
  const U = G.util;

  const status = {
    demo: {
      name: "DEMO MARKET ADAPTER", state: "OK", lastSuccess: null, latencyMs: 0, error: null, fallback: null,
      note: "bundled fixtures v" + (G.GMT_FIXTURES ? G.GMT_FIXTURES.meta.fixturesVersion : "?")
    },
    live: {
      name: "LIVE MARKET (yfinance)", state: "UNCONFIGURED", lastSuccess: null, latencyMs: null, error: null,
      fallback: "no live.config.js — DEMO primary", note: "see live.config.js"
    },
    congressDemo: {
      name: "DEMO CONGRESS ADAPTER", state: "OK", lastSuccess: null, latencyMs: 0, error: null, fallback: null,
      note: "fixtures-congress.js"
    },
    congressLive: {
      name: "LIVE CONGRESS (sqlite)", state: "UNCONFIGURED", lastSuccess: null, latencyMs: null, error: null,
      fallback: "no API — DEMO congress", note: "/api/terminal/congress/*"
    }
  };
  const listeners = [];
  function emit() { listeners.forEach(f => { try { f(); } catch (e) {} }); }

  function liveCfg() {
    return (typeof window.GMT_LIVE_CONFIG === "object" && window.GMT_LIVE_CONFIG) || null;
  }
  function canHttp() {
    return location.protocol !== "file:";
  }

  const DemoAdapter = {
    id: "demo",
    get(dataset) {
      const t0 = performance.now();
      const F = G.GMT_FIXTURES;
      const map = {
        tape: F.tape, stocks: F.stocks, aapl60: F.aapl60,
        metals: F.metals, sectors: F.sectors, news: F.news, meta: [F.meta]
      };
      if (!map[dataset]) throw new Error("unknown dataset " + dataset);
      const asof = dataset === "metals" ? F.meta.metalsAsOf : F.meta.demoAsOf;
      status.demo.state = "OK";
      status.demo.lastSuccess = U.nowIso();
      status.demo.latencyMs = Math.round(performance.now() - t0);
      return {
        data: map[dataset],
        prov: {
          adapter: "demo", source: "bundled market fixtures v" + F.meta.fixturesVersion,
          asof: asof, mode: "DEMO", latencyMs: status.demo.latencyMs, error: null,
          fallback: null, convention: F.meta.convention
        }
      };
    }
  };

  const LiveAdapter = {
    id: "live",
    available() {
      const c = liveCfg();
      if (!canHttp()) {
        status.live.state = "DISABLED";
        status.live.fallback = "file:// — DEMO market";
        return false;
      }
      if (!c || !c.endpoints || !c.endpoints.quotes) {
        status.live.state = "UNCONFIGURED";
        status.live.fallback = "no endpoints — DEMO market";
        return false;
      }
      return true;
    },
    get(dataset) {
      const c = liveCfg();
      const url = c && c.endpoints ? c.endpoints[dataset] || c.endpoints.quotes : null;
      if (!url) return Promise.reject(new Error("no endpoint for " + dataset));
      const t0 = performance.now();
      const sep = url.indexOf("?") >= 0 ? "&" : "?";
      const loadSnap = () => {
        const snapName = dataset === "sectors" ? "sectors_mkt" : dataset;
        return U.fetchJson("snapshot/" + encodeURIComponent(snapName) + ".json", 8000)
          .then(j => {
            status.live.state = "OK";
            status.live.lastSuccess = U.nowIso();
            status.live.error = null;
            status.live.fallback = "static snapshot";
            emit();
            return {
              data: j.data,
              prov: {
                adapter: "snapshot", source: "ci-terminal snapshot",
                asof: j.asof || U.nowIso(), mode: "SNAP",
                latencyMs: Math.round(performance.now() - t0), error: null, fallback: "static snapshot",
                convention: j.convention || "cached yfinance snapshot"
              }
            };
          });
      };
      // Static-first on Vercel hosting to avoid needless /api/* 404 probes
      const isStaticHost = typeof location !== "undefined" && /\.vercel\.app$/i.test(location.hostname || "");
      if (isStaticHost) return loadSnap();
      return U.fetchJson(url + sep + "dataset=" + encodeURIComponent(dataset), (c && c.timeoutMs) || 12000)
        .then(j => {
          status.live.state = "OK";
          status.live.lastSuccess = U.nowIso();
          status.live.latencyMs = Math.round(performance.now() - t0);
          status.live.error = null; status.live.fallback = null; emit();
          return {
            data: j.data,
            prov: {
              adapter: "live", source: (c && c.sourceName) || "yfinance",
              asof: j.asof || U.nowIso(), mode: "LIVE",
              latencyMs: status.live.latencyMs, error: null, fallback: null,
              convention: j.convention || "live yfinance"
            }
          };
        })
        .catch(err => {
          return loadSnap().catch(() => {
            status.live.state = "ERROR";
            status.live.error = String(err && err.message || err);
            status.live.fallback = "live market failed → DEMO";
            status.live.latencyMs = Math.round(performance.now() - t0);
            emit();
            throw err;
          });
        });
    }
  };

  /* ---------- Congress ---------- */
  const CongressDemo = {
    wire() {
      const F = G.GMT_CONGRESS_FIXTURES;
      return {
        data: F.wire.slice(),
        prov: { adapter: "congress-demo", source: "fixtures-congress", asof: F.meta.demoAsOf, mode: "DEMO", convention: F.meta.convention }
      };
    },
    summary() {
      const F = G.GMT_CONGRESS_FIXTURES;
      return {
        data: F.summary,
        prov: { adapter: "congress-demo", source: "fixtures-congress", asof: F.meta.demoAsOf, mode: "DEMO" }
      };
    },
    holders(ticker) {
      const F = G.GMT_CONGRESS_FIXTURES;
      const t = (ticker || "NVDA").toUpperCase();
      const h = F.holders[t] || F.holders.NVDA;
      return {
        data: h,
        prov: { adapter: "congress-demo", source: "fixtures-congress", asof: F.meta.demoAsOf, mode: "DEMO" }
      };
    },
    sectors() {
      const F = G.GMT_CONGRESS_FIXTURES;
      return {
        data: F.sectors,
        prov: { adapter: "congress-demo", source: "fixtures-congress", asof: F.meta.demoAsOf, mode: "DEMO" }
      };
    },
    sector(sector) {
      const F = G.GMT_CONGRESS_FIXTURES;
      const s = sector || "Technology";
      const d = F.sectorDesk[s] || F.sectorDesk.Technology;
      return {
        data: d,
        prov: { adapter: "congress-demo", source: "fixtures-congress", asof: F.meta.demoAsOf, mode: "DEMO" }
      };
    },
    politician(name) {
      const F = G.GMT_CONGRESS_FIXTURES;
      const n = name || "Demo House A";
      let d = F.politicians[n];
      if (!d) {
        const keys = Object.keys(F.politicians);
        d = F.politicians[keys[0]];
      }
      return {
        data: d,
        prov: { adapter: "congress-demo", source: "fixtures-congress", asof: F.meta.demoAsOf, mode: "DEMO" }
      };
    },
    chart(ticker) {
      // reuse AAPL 60 demo series as placeholder for any ticker offline
      const s = (G.GMT_FIXTURES && G.GMT_FIXTURES.aapl60) || [];
      return {
        data: { ticker: (ticker || "AAPL").toUpperCase(), series: s, sessions: s.length },
        prov: { adapter: "demo", source: "fixtures aapl60 proxy", asof: G.GMT_FIXTURES.meta.demoAsOf, mode: "DEMO" }
      };
    }
  };

  const CongressLive = {
    available() {
      const c = liveCfg();
      if (!canHttp()) {
        status.congressLive.state = "DISABLED";
        status.congressLive.fallback = "file:// — DEMO congress";
        return false;
      }
      if (!c || !c.endpoints || !c.endpoints.congressWire) {
        status.congressLive.state = "UNCONFIGURED";
        status.congressLive.fallback = "no congress endpoints";
        return false;
      }
      return true;
    },
    fetch(path, timeout) {
      const t0 = performance.now();
      const isStaticHost = typeof location !== "undefined" && /\.vercel\.app$/i.test(location.hostname || "");
      const req = isStaticHost ? Promise.reject(new Error("static-snapshot-mode")) : U.fetchJson(path, timeout || 12000);
      return req.then(j => {
        status.congressLive.state = "OK";
        status.congressLive.lastSuccess = U.nowIso();
        status.congressLive.latencyMs = Math.round(performance.now() - t0);
        status.congressLive.error = null;
        status.congressLive.fallback = null;
        emit();
        return j;
      }).catch(err => {
        const rawUrl = String(path || "");
        const qIdx = rawUrl.indexOf("?");
        const clean = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        const qs = new URLSearchParams(qIdx >= 0 ? rawUrl.slice(qIdx + 1) : "");

        const rewritePhotos = (rows) => {
          if (!Array.isArray(rows)) return;
          rows.forEach(r => {
            if (r && r.photo_url && String(r.photo_url).startsWith("/politicians/") && r.bioguide_id) {
              r.photo_url = "https://unitedstates.github.io/images/congress/225x275/" + r.bioguide_id + ".jpg";
            }
          });
        };

        const loadAllWire = () => {
          if (!CongressLive._snapWirePromise) {
            CongressLive._snapWirePromise = U.fetchJson("snapshot/wire_all.json", 12000)
              .catch(() => U.fetchJson("snapshot/wire.json", 8000))
              .then(j => {
                if (j && Array.isArray(j.data)) rewritePhotos(j.data);
                return j;
              });
          }
          return CongressLive._snapWirePromise;
        };

        const markSnap = () => {
          status.congressLive.state = "OK";
          status.congressLive.lastSuccess = U.nowIso();
          status.congressLive.error = null;
          status.congressLive.fallback = "static snapshot";
          emit();
        };

        if (clean.endsWith("/congress/wire")) {
          return loadAllWire().then(j => {
            const all = (j && j.data) || [];
            const df = (qs.get("date_field") || "filing").toLowerCase() === "trade" ? "trade_date" : "filing_date";
            const month = (qs.get("month") || "").trim();
            const ch = (qs.get("chamber") || "").toLowerCase();
            const pa = (qs.get("party") || "").toUpperCase();
            const si = (qs.get("side") || "").toUpperCase();
            const tag = (qs.get("tag") || "").toLowerCase();
            const minScore = qs.get("min_score") != null && qs.get("min_score") !== "" ? Number(qs.get("min_score")) : null;
            const q = (qs.get("q") || "").trim().toLowerCase();
            const lim = Number(qs.get("limit") || 200);
            const offset = Number(qs.get("offset") || 0);
            const filtered = all.filter(r => {
              if (month && !q) {
                const d = String(r[df] || r.filing_date || r.trade_date || "");
                if (d.slice(0, 7) !== month) return false;
              }
              if (ch && ch !== "all" && String(r.chamber || "").toLowerCase() !== ch) return false;
              if (pa && pa !== "ALL" && String(r.party || "").toUpperCase() !== pa) return false;
              if (si && si !== "ALL") {
                const rs = String(r.side || "").toUpperCase();
                if (si === "BUY" || si === "PURCHASE") { if (rs !== "BUY") return false; }
                else if (si === "SELL" || si === "SALE") { if (rs !== "SELL") return false; }
                else if (rs !== si) return false;
              }
              if (tag && String(r.tag || "").toLowerCase() !== tag) return false;
              if (minScore != null && !isNaN(minScore) && Number(r.score || 0) < minScore) return false;
              if (q) {
                const hay = (String(r.politician || "") + " " + String(r.ticker || "") + " " + String(r.asset || "")).toLowerCase();
                if (hay.indexOf(q) < 0) return false;
              }
              return true;
            });
            const page = filtered.slice(offset, offset + lim);
            markSnap();
            return {
              data: page,
              total: filtered.length,
              count: page.length,
              month: month || null,
              date_field: df === "trade_date" ? "trade" : "filing",
              offset: offset,
              limit: lim,
              mode: "SNAPSHOT",
              source: "snapshot (" + all.length.toLocaleString() + " trades)",
              asof: j.asof || U.nowIso()
            };
          });
        }

        if (clean.endsWith("/congress/months")) {
          const by = (qs.get("by") || "filing").toLowerCase() === "trade" ? "trade_date" : "filing_date";
          return loadAllWire().then(j => {
            const counts = {};
            const names = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
            ((j && j.data) || []).forEach(r => {
              const d = String(r[by] || r.filing_date || r.trade_date || "");
              if (d.length >= 7) {
                const m = d.slice(0, 7);
                counts[m] = (counts[m] || 0) + 1;
              }
            });
            const months = Object.keys(counts).sort().reverse().map(m => ({
              month: m,
              year: Number(m.slice(0, 4)),
              month_num: Number(m.slice(5, 7)),
              label: (names[Number(m.slice(5, 7)) - 1] || "") + " " + m.slice(0, 4),
              count: counts[m]
            }));
            markSnap();
            return { data: months, by: by === "trade_date" ? "trade" : "filing", mode: "SNAPSHOT", source: "snapshot", asof: j.asof || U.nowIso() };
          });
        }

        if (clean.indexOf("/congress/holders/") >= 0) {
          const tkr = decodeURIComponent(clean.split("/congress/holders/")[1] || "").toUpperCase();
          return loadAllWire().then(j => {
            const byPol = {};
            let totalTrades = 0, buyCount = 0, sellCount = 0, buyVol = 0, sellVol = 0;
            let assetName = tkr, assetSector = "";
            ((j && j.data) || []).forEach(r => {
              if (String(r.ticker || "").toUpperCase() !== tkr) return;
              totalTrades++;
              if (r.asset && assetName === tkr) assetName = r.asset;
              if (r.sector && !assetSector) assetSector = r.sector;
              const isBuy = String(r.side || "").toUpperCase() === "BUY";
              let mid = 0;
              const vmin = Number(r.amount_min || r.value_min || 0), vmax = Number(r.amount_max || r.value_max || 0);
              if (vmin > 0 && vmax > 0) mid = (vmin + vmax) / 2;
              else if (vmin > 0) mid = vmin;
              else if (vmax > 0) mid = vmax;
              if (isBuy) { buyCount++; buyVol += mid; } else { sellCount++; sellVol += mid; }
              const k = r.politician || "Unknown";
              if (!byPol[k]) {
                byPol[k] = {
                  name: k, party: r.party, chamber: r.chamber, state_district: r.state_district,
                  bioguide_id: r.bioguide_id, photo_url: r.photo_url,
                  trades: 0, buys: 0, sells: 0, last_date: null, last_side: null
                };
              }
              byPol[k].trades++;
              if (isBuy) byPol[k].buys++; else byPol[k].sells++;
              const td = r.trade_date || r.filing_date || "";
              if (td && (!byPol[k].last_date || td > byPol[k].last_date)) {
                byPol[k].last_date = td;
                byPol[k].last_side = r.side;
              }
            });
            const list = Object.values(byPol).sort((a, b) => b.trades - a.trades);
            const houseCount = list.filter(p => String(p.chamber || "").toLowerCase() === "house").length;
            const senateCount = list.filter(p => String(p.chamber || "").toLowerCase() === "senate").length;
            const totBS = buyCount + sellCount;
            const buyPct = totBS ? Math.round((buyCount / totBS) * 1000) / 10 : 0;
            const sellPct = totBS ? Math.round((sellCount / totBS) * 1000) / 10 : 0;
            const pcRatio = buyCount ? Math.round((sellCount / buyCount) * 100) / 100 : (sellCount ? 9.99 : 0);
            const sentiment = buyPct >= 65 ? "BULLISH" : (buyPct <= 35 ? "BEARISH" : "NEUTRAL");
            const sentimentColor = buyPct >= 65 ? "#00C176" : (buyPct <= 35 ? "#FF4D4F" : "#FFA028");
            markSnap();
            return {
              data: {
                ticker: tkr,
                name: assetName,
                sector: assetSector || "—",
                unique_politicians: list.length,
                total_politicians: list.length,
                house_count: houseCount,
                senate_count: senateCount,
                total_trades: totalTrades,
                positioning: {
                  sentiment: sentiment,
                  sentiment_color: sentimentColor,
                  put_call_ratio: pcRatio,
                  buy_count: buyCount,
                  sell_count: sellCount,
                  buy_pct: buyPct,
                  sell_pct: sellPct,
                  buy_volume: Math.round(buyVol),
                  sell_volume: Math.round(sellVol)
                },
                politicians: list,
                holders: list
              },
              mode: "SNAPSHOT",
              source: "snapshot",
              asof: j.asof || U.nowIso()
            };
          });
        }

        if (clean.endsWith("/congress/politician")) {
          const name = (qs.get("name") || "").trim().toLowerCase();
          return loadAllWire().then(j => {
            const all = (j && j.data) || [];
            let trades = all.filter(r => String(r.politician || "").toLowerCase() === name);
            if (!trades.length && name) {
              trades = all.filter(r => String(r.politician || "").toLowerCase().indexOf(name) >= 0);
            }
            trades = trades.slice().sort((a, b) => String(b.trade_date || b.filing_date || "").localeCompare(String(a.trade_date || a.filing_date || "")));
            const first = trades[0] || {};
            const byTk = {};
            trades.forEach(r => {
              const tk = r.ticker;
              if (!tk) return;
              if (!byTk[tk]) {
                byTk[tk] = {
                  ticker: tk, trades: 0, buys: 0, sells: 0,
                  buy_vol: 0, sell_vol: 0, net_vol: 0,
                  last_trade_date: null, last_filing_date: null, last_side: null, last_position_hint: null,
                  asset_class: r.asset_class || (String(tk).startsWith("XX") ? "bond" : "stock"),
                  sector: r.sector || ""
                };
              }
              if (r.asset_class === "option") byTk[tk].asset_class = "option";
              if (r.sector && !byTk[tk].sector) byTk[tk].sector = r.sector;
              byTk[tk].trades++;
              const vmin = Number(r.amount_min || r.value_min || 0), vmax = Number(r.amount_max || r.value_max || 0);
              const mid = (vmin > 0 && vmax > 0) ? (vmin + vmax) / 2 : (vmin || vmax || 0);
              if (String(r.side || "").toUpperCase() === "BUY") {
                byTk[tk].buys++;
                byTk[tk].buy_vol += mid;
              } else {
                byTk[tk].sells++;
                byTk[tk].sell_vol += mid;
              }
              byTk[tk].net_vol = Math.round(byTk[tk].buy_vol - byTk[tk].sell_vol);
              const td = r.trade_date || "";
              const fd = r.filing_date || "";
              if (td && (!byTk[tk].last_trade_date || td > byTk[tk].last_trade_date)) {
                byTk[tk].last_trade_date = td;
                byTk[tk].last_side = r.side;
                byTk[tk].last_position_hint = r.position_hint || null;
              }
              if (fd && (!byTk[tk].last_filing_date || fd > byTk[tk].last_filing_date)) {
                byTk[tk].last_filing_date = fd;
              }
            });
            const tickersList = Object.values(byTk).sort((a, b) => String(b.last_trade_date || "").localeCompare(String(a.last_trade_date || "")));
            markSnap();
            return {
              data: {
                name: first.politician || qs.get("name"),
                party: first.party, chamber: first.chamber, state_district: first.state_district,
                bioguide_id: first.bioguide_id, photo_url: first.photo_url,
                trades_total: trades.length,
                unique_tickers: tickersList.length,
                tickers: tickersList,
                recent_trades: trades
              },
              mode: "SNAPSHOT",
              source: "snapshot",
              asof: j.asof || U.nowIso()
            };
          });
        }

        if (clean.endsWith("/congress/returns")) {
          const mode = (qs.get("mode") || "member").toLowerCase();
          const month = (qs.get("month") || "").trim();
          const side = (qs.get("side") || "ALL").toUpperCase();
          const ch = (qs.get("chamber") || "ALL").toLowerCase();
          const primaryFile = month ? ("snapshot/returns/" + encodeURIComponent(month) + ".json") : "snapshot/returns_all.json";
          return U.fetchJson(primaryFile, 8000)
            .catch(() => U.fetchJson("snapshot/returns_all.json", 8000))
            .then(j => {
              let d = (j && j.data) ? Object.assign({}, j.data) : null;
              if (d && Array.isArray(d.rows)) {
                rewritePhotos(d.rows);
                if (ch !== "all") {
                  d.rows = d.rows.filter(r => String(r.chamber || "").toLowerCase() === ch);
                }
              }
              markSnap();
              return {
                data: d || { mode: mode, scored: 0, skipped: 0, tickers_priced: 0, rows: [], offline: true },
                mode: "SNAPSHOT",
                source: "yfinance precomputed snapshot",
                asof: (j && j.asof) || U.nowIso()
              };
            })
            .catch(() => {
              markSnap();
              return {
                data: { mode: mode, scored: 0, skipped: 0, tickers_priced: 0, rows: [], offline: true },
                mode: "SNAPSHOT",
                source: "snapshot (returns unavailable for " + (month || side) + ")",
                asof: U.nowIso()
              };
            });
        }

        if (clean.indexOf("/api/terminal/market/") >= 0) {
          const tkr = decodeURIComponent(clean.split("/api/terminal/market/")[1] || "").toUpperCase();
          const safe = tkr.replace(/[^A-Z0-9.\-]/g, "_");
          return U.fetchJson("snapshot/charts/" + encodeURIComponent(safe) + ".json", 8000)
            .then(j => {
              markSnap();
              return {
                data: (j && j.data) || { ticker: tkr, series: [], offline: true },
                mode: "SNAPSHOT",
                source: (j && j.source) || "yfinance daily snapshot",
                asof: (j && j.asof) || U.nowIso()
              };
            })
            .catch(() => {
              markSnap();
              return {
                data: { ticker: tkr, series: [], offline: true },
                mode: "SNAPSHOT",
                source: "snapshot (no cached chart for " + tkr + ")",
                asof: U.nowIso()
              };
            });
        }

        if (clean.endsWith("/congress/sector")) {
          const sec = (qs.get("sector") || "Technology").trim();
          const slug = sec.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "technology";
          return U.fetchJson("snapshot/sectors/" + encodeURIComponent(slug) + ".json", 8000)
            .catch(() => U.fetchJson("snapshot/sector.json", 8000))
            .then(j => {
              if (j && j.data && Array.isArray(j.data.politicians)) rewritePhotos(j.data.politicians);
              markSnap();
              return j;
            });
        }

        let snapFile = null;
        if (clean.endsWith("/congress/summary")) snapFile = "snapshot/summary.json";
        else if (clean.endsWith("/congress/sectors")) snapFile = "snapshot/sectors.json";
        if (snapFile) {
          return U.fetchJson(snapFile, 8000).then(j => {
            markSnap();
            return j;
          }).catch(() => {
            status.congressLive.state = "ERROR";
            status.congressLive.error = String(err && err.message || err);
            status.congressLive.fallback = "congress live failed → DEMO";
            status.congressLive.latencyMs = Math.round(performance.now() - t0);
            emit();
            throw err;
          });
        }
        status.congressLive.state = "ERROR";
        status.congressLive.error = String(err && err.message || err);
        status.congressLive.fallback = "congress live failed → DEMO";
        status.congressLive.latencyMs = Math.round(performance.now() - t0);
        emit();
        throw err;
      });
    },
    months(by) {
      const c = liveCfg();
      let url = c.endpoints.congressMonths || "/api/terminal/congress/months";
      url += (url.indexOf("?") >= 0 ? "&" : "?") + "by=" + encodeURIComponent(by || "filing");
      return this.fetch(url).then(j => ({
        data: j.data,
        by: j.by,
        prov: { adapter: "congress-live", source: j.source || "sqlite", asof: j.asof || U.nowIso(), mode: "LIVE" }
      }));
    },
    wire(params) {
      const c = liveCfg();
      let url = c.endpoints.congressWire;
      const q = [];
      if (params) {
        if (params.chamber && params.chamber !== "ALL") q.push("chamber=" + encodeURIComponent(params.chamber));
        if (params.party && params.party !== "ALL") q.push("party=" + encodeURIComponent(params.party));
        if (params.side && params.side !== "ALL") q.push("side=" + encodeURIComponent(params.side));
        if (params.month) q.push("month=" + encodeURIComponent(params.month));
        if (params.date_field) q.push("date_field=" + encodeURIComponent(params.date_field));
        if (params.q) q.push("q=" + encodeURIComponent(params.q));
        if (params.tag && params.tag !== "ALL") q.push("tag=" + encodeURIComponent(params.tag));
        if (params.min_score != null && params.min_score !== "") q.push("min_score=" + encodeURIComponent(params.min_score));
        if (params.limit) q.push("limit=" + params.limit);
        if (params.offset) q.push("offset=" + params.offset);
        if (params.enrich === false) q.push("enrich=false");
        if (params.enrich === true) q.push("enrich=true");
      }
      if (q.length) url += (url.indexOf("?") >= 0 ? "&" : "?") + q.join("&");
      return this.fetch(url).then(j => ({
        data: j.data,
        meta: {
          total: j.total, count: j.count, month: j.month, date_field: j.date_field,
          group_counts: j.group_counts || {}, offset: j.offset, limit: j.limit
        },
        prov: {
          adapter: "congress-live", source: j.source || "sqlite",
          asof: j.asof || U.nowIso(), mode: "LIVE", convention: j.convention
        }
      }));
    },
    summary() {
      const c = liveCfg();
      return this.fetch(c.endpoints.congressSummary).then(j => ({
        data: j.data,
        prov: { adapter: "congress-live", source: j.source || "sqlite", asof: j.asof || U.nowIso(), mode: "LIVE" }
      }));
    },
    returns(params) {
      const c = liveCfg();
      let url = c.endpoints.congressReturns || "/api/terminal/congress/returns";
      const q = [];
      if (params) {
        if (params.month) q.push("month=" + encodeURIComponent(params.month));
        if (params.date_field) q.push("date_field=" + encodeURIComponent(params.date_field));
        if (params.side && params.side !== "ALL") q.push("side=" + encodeURIComponent(params.side));
        if (params.chamber && params.chamber !== "ALL") q.push("chamber=" + encodeURIComponent(params.chamber));
        if (params.mode) q.push("mode=" + encodeURIComponent(params.mode));
        if (params.limit) q.push("limit=" + params.limit);
      }
      if (q.length) url += (url.indexOf("?") >= 0 ? "&" : "?") + q.join("&");
      // longer timeout — yfinance pricing pool
      return this.fetch(url, 60000).then(j => ({
        data: j.data,
        prov: {
          adapter: "congress-live", source: j.source || "sqlite+yfinance",
          asof: j.asof || U.nowIso(), mode: "LIVE", convention: j.convention
        }
      }));
    },
    holders(ticker) {
      const c = liveCfg();
      const base = c.endpoints.congressHolders || "/api/terminal/congress/holders";
      return this.fetch(base.replace(/\/$/, "") + "/" + encodeURIComponent((ticker || "AAPL").toUpperCase())).then(j => ({
        data: j.data,
        prov: { adapter: "congress-live", source: j.source || "sqlite", asof: j.asof || U.nowIso(), mode: "LIVE", convention: j.convention }
      }));
    },
    sectors() {
      const c = liveCfg();
      return this.fetch(c.endpoints.congressSectors || "/api/terminal/congress/sectors").then(j => ({
        data: j.data,
        prov: { adapter: "congress-live", source: j.source || "sqlite", asof: j.asof || U.nowIso(), mode: "LIVE" }
      }));
    },
    sector(sector) {
      const c = liveCfg();
      let url = c.endpoints.congressSector || "/api/terminal/congress/sector";
      if (sector) url += (url.indexOf("?") >= 0 ? "&" : "?") + "sector=" + encodeURIComponent(sector);
      return this.fetch(url).then(j => ({
        data: j.data,
        prov: { adapter: "congress-live", source: j.source || "sqlite", asof: j.asof || U.nowIso(), mode: "LIVE", convention: j.convention }
      }));
    },
    politician(name) {
      const c = liveCfg();
      let url = c.endpoints.congressPol || "/api/terminal/congress/politician";
      if (name) url += (url.indexOf("?") >= 0 ? "&" : "?") + "name=" + encodeURIComponent(name);
      return this.fetch(url).then(j => ({
        data: j.data,
        prov: { adapter: "congress-live", source: j.source || "sqlite", asof: j.asof || U.nowIso(), mode: "LIVE" }
      }));
    },
    chart(ticker, fromDate) {
      const c = liveCfg();
      const base = c.endpoints.marketChart || "/api/terminal/market";
      let url = base.replace(/\/$/, "") + "/" + encodeURIComponent((ticker || "AAPL").toUpperCase()) + "?sessions=180";
      if (fromDate) url += "&from_date=" + encodeURIComponent(String(fromDate).slice(0, 10));
      return this.fetch(url).then(j => ({
        data: j.data,
        prov: { adapter: "live", source: j.source || "yfinance", asof: j.asof || U.nowIso(), mode: j.mode || "LIVE", convention: j.convention }
      }));
    }
  };

  const cache = {};
  const congressCache = {};

  function withFallback(key, liveFn, demoFn) {
    if (CongressLive.available()) {
      return liveFn()
        .then(r => { congressCache[key] = r; return r; })
        .catch(() => {
          if (congressCache[key] && congressCache[key].prov.mode === "LIVE") {
            const stale = {
              data: congressCache[key].data,
              prov: Object.assign({}, congressCache[key].prov, { mode: "STALE", fallback: "last LIVE congress cache" })
            };
            return stale;
          }
          status.congressDemo.lastSuccess = U.nowIso();
          return demoFn();
        });
    }
    status.congressDemo.lastSuccess = U.nowIso();
    return Promise.resolve(demoFn());
  }

  const Hub = {
    mode: "DEMO",
    congressMode: "DEMO",
    get(dataset) {
      if (LiveAdapter.available()) {
        return LiveAdapter.get(dataset)
          .then(r => { cache[dataset] = r; Hub.mode = "LIVE"; emit(); return r; })
          .catch(() => {
            const r = cache[dataset] && cache[dataset].prov.mode === "LIVE"
              ? { data: cache[dataset].data, prov: Object.assign({}, cache[dataset].prov, { mode: "STALE", fallback: "stale LIVE market cache" }) }
              : DemoAdapter.get(dataset);
            Hub.mode = r.prov.mode === "STALE" ? "STALE" : "DEMO";
            emit();
            return r;
          });
      }
      const r = DemoAdapter.get(dataset);
      Hub.mode = "DEMO";
      return Promise.resolve(r);
    },
    getCongress(kind, arg, params) {
      /* LIVE-first: no offline DEMO for congress when API is configured.
         file:// still gets demo fixtures so static open doesn't hard-crash. */
      const liveOnly = CongressLive.available();
      const key = kind + ":" + (arg || "") + ":" + JSON.stringify(params || {});

      function failLive(err) {
        status.congressLive.state = "ERROR";
        status.congressLive.error = String(err && err.message || err);
        emit();
        return Promise.reject(err);
      }

      if (kind === "months") {
        if (liveOnly) return CongressLive.months(arg || (params && params.by) || "filing").then(r => { Hub.congressMode = "LIVE"; return r; }).catch(failLive);
        return Promise.resolve({ data: [], by: "filing", prov: { mode: "OFFLINE", source: "none" } });
      }
      if (kind === "wire") {
        if (liveOnly) {
          return CongressLive.wire(params || {}).then(r => {
            congressCache[key] = r; Hub.congressMode = "LIVE"; emit(); return r;
          }).catch(err => {
            if (congressCache[key]) {
              const stale = { data: congressCache[key].data, meta: congressCache[key].meta, prov: Object.assign({}, congressCache[key].prov, { mode: "STALE" }) };
              Hub.congressMode = "STALE"; return stale;
            }
            return failLive(err);
          });
        }
        // file:// only
        let rows = CongressDemo.wire().data;
        return Promise.resolve({ data: rows, meta: { total: rows.length, count: rows.length }, prov: CongressDemo.wire().prov });
      }
      if (kind === "summary") {
        if (liveOnly) return CongressLive.summary().then(r => { Hub.congressMode = "LIVE"; return r; }).catch(failLive);
        return Promise.resolve(CongressDemo.summary());
      }
      if (kind === "holders") {
        if (liveOnly) return CongressLive.holders(arg).then(r => { Hub.congressMode = "LIVE"; return r; }).catch(failLive);
        return Promise.resolve(CongressDemo.holders(arg));
      }
      if (kind === "sectors") {
        if (liveOnly) return CongressLive.sectors();
        return Promise.resolve(CongressDemo.sectors());
      }
      if (kind === "sector") {
        if (liveOnly) return CongressLive.sector(arg);
        return Promise.resolve(CongressDemo.sector(arg));
      }
      if (kind === "politician") {
        if (liveOnly) return CongressLive.politician(arg);
        return Promise.resolve(CongressDemo.politician(arg));
      }
      if (kind === "returns") {
        if (liveOnly) {
          return CongressLive.returns(params || arg || {}).then(r => {
            Hub.congressMode = "LIVE"; emit(); return r;
          });
        }
        return Promise.resolve({
          data: { mode: "trade", rows: [], scored: 0, skipped: 0 },
          prov: { mode: "OFFLINE", source: "none" }
        });
      }
      if (kind === "chart") {
        // getCongress("chart", ticker, { from_date })
        const tk = arg;
        const fd = (params && params.from_date) || null;
        if (LiveAdapter.available() || CongressLive.available()) {
          return CongressLive.chart(tk, fd);
        }
        return Promise.resolve(CongressDemo.chart(tk));
      }
      return Promise.reject(new Error("unknown congress kind " + kind));
    },
    status() { return status; },
    cache() { return cache; },
    adapters() { return [status.demo, status.live, status.congressDemo, status.congressLive]; },
    onChange(fn) { listeners.push(fn); },
    refreshLiveProbe() {
      const jobs = [];
      if (LiveAdapter.available()) jobs.push(LiveAdapter.get("tape").then(() => true).catch(() => false));
      if (CongressLive.available()) jobs.push(CongressLive.summary().then(() => true).catch(() => false));
      return Promise.all(jobs).then(rs => rs.some(Boolean));
    }
  };

  G.data = { Hub, DemoAdapter, LiveAdapter, CongressDemo, CongressLive, status };
})(window.GMT);
