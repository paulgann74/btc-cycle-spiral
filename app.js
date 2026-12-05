/* Bitcoin Cycle Lab — live client, no build step */
(function () {
  "use strict";

  const GREEN = "#3ecf8e";
  const RED = "#ff5b6e";
  const GOLD = "#f0c14b";
  const GREY = "#8b97a8";
  const ERA_COLORS = {
    "2012": "#9aa8bd", "2016": "#6ea8fe", "2020": "#3ecf8e", "2024": "#f7931a",
    "2013": "#9aa8bd", "2017": "#6ea8fe", "2021": "#3ecf8e", "2025": "#f7931a",
    "2015": "#9aa8bd", "2018": "#6ea8fe", "2022": "#3ecf8e", "2026": "#f7931a",
  };
  const TOP_PX = 126296;
  const REST_APIS = [
    { name: "Coinbase", url: "https://api.exchange.coinbase.com/products/BTC-USD/ticker",
      parse: (j) => ({ price: +j.price, time: j.time ? new Date(j.time) : new Date() }) },
    { name: "CoinGecko", url: "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd",
      parse: (j) => ({ price: +j.bitcoin.usd, time: new Date() }) },
    { name: "Kraken", url: "https://api.kraken.com/0/public/Ticker?pair=XBTUSD",
      parse: (j) => { const row = j.result.XXBTZUSD || Object.values(j.result)[0]; return { price: +row.c[0], time: new Date() }; } },
  ];

  const $ = (id) => document.getElementById(id);
  const svgEl = (name, attrs) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    return el;
  };

  const state = {
    data: null,
    mode: "days",
    livePrice: null,
    liveTime: null,
    liveSource: null,
    wsOpen: false,
    blockHeight: null,
    blockTime: null,
    candlesAdded: 0,
    candleLast: null,
    mvrvLast: null,
    lastMarkerAt: 0,
  };

  function fmtUSD(n, digits) {
    if (n == null || !isFinite(n)) return "—";
    const d = digits != null ? digits : (n >= 1000 ? 0 : 2);
    return "$" + Number(n).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
  }
  function fmtPct(n, digits) {
    if (n == null || !isFinite(n)) return "—";
    return (n > 0 ? "+" : "") + n.toFixed(digits == null ? 1 : digits) + "%";
  }
  function fmtInt(n) { return Number(n).toLocaleString("en-US"); }
  function fmtMDY(iso) {
    if (!iso) return "—";
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const [y, m, d] = iso.split("-").map(Number);
    return months[m - 1] + " " + d + " " + y;
  }
  function svgCallout(svg, x, y, ax, ay, lines, fill, anchor, fontSize) {
    const size = fontSize || 12;
    svg.appendChild(svgEl("line", { x1: x, y1: y, x2: ax, y2: ay, stroke: fill, "stroke-width": 1, opacity: 0.7 }));
    const halo = "filter: drop-shadow(0 0 5px #080c14) drop-shadow(0 1px 3px #080c14);";
    const n = lines.length;
    lines.forEach((line, i) => {
      const t = svgEl("text", {
        x: ax,
        y: ay + (i - (n - 1) / 2) * (size + 2),
        fill,
        "font-size": size,
        "font-weight": i === 0 ? 600 : 500,
        "font-family": "Instrument Sans, sans-serif",
        "text-anchor": anchor,
        "dominant-baseline": "middle",
        style: halo,
      });
      t.textContent = line;
      svg.appendChild(t);
    });
  }
  function parseISO(s) {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }
  function isoFromUTC(ms) { return new Date(ms).toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((parseISO(b) - parseISO(a)) / 86400000); }
  function todayISO() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function formatET(date, withSeconds) {
    const opts = { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
    if (withSeconds) opts.second = "2-digit";
    return new Intl.DateTimeFormat("en-US", opts).format(date);
  }
  function weekEndISO(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dow = dt.getUTCDay();
    if (dow !== 0) dt.setUTCDate(dt.getUTCDate() + (7 - dow));
    return dt.toISOString().slice(0, 10);
  }
  function priceNow() {
    return state.livePrice || (state.data && state.data.today && state.data.today.bitstamp_close);
  }

  /* ---------- SVG helpers ---------- */
  function animateStroke(el, ms, delay) {
    try {
      const len = el.getTotalLength();
      el.style.strokeDasharray = String(len);
      el.style.strokeDashoffset = String(len);
      el.getBoundingClientRect();
      el.style.transition = `stroke-dashoffset ${ms}ms cubic-bezier(.22,.7,.2,1) ${delay || 0}ms`;
      requestAnimationFrame(() => { el.style.strokeDashoffset = "0"; });
    } catch (e) { /* ignore */ }
  }
  function makeChart(svg, opts) {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const W = opts.w || 960, H = opts.h || 440;
    const p = Object.assign({ l: 64, r: 24, t: 24, b: 44 }, opts.pad);
    const iw = W - p.l - p.r, ih = H - p.t - p.b;
    const xS = (x) => p.l + ((x - opts.x0) / (opts.x1 - opts.x0)) * iw;
    const yS = (y) => p.t + ((opts.y1 - y) / (opts.y1 - opts.y0)) * ih;
    const g = svgEl("g", { class: "plot" });
    svg.appendChild(g);
    return { W, H, p, iw, ih, xS, yS, g, svg, x0: opts.x0, x1: opts.x1, y0: opts.y0, y1: opts.y1 };
  }
  function drawAxes(ch, xTicks, yTicks, xFmt, yFmt) {
    xTicks.forEach((x) => {
      const px = ch.xS(x);
      ch.g.appendChild(svgEl("line", { x1: px, y1: ch.p.t, x2: px, y2: ch.p.t + ch.ih, class: "grid-line" }));
      const t = svgEl("text", { x: px, y: ch.p.t + ch.ih + 18, class: "axis-label", "text-anchor": "middle" });
      t.textContent = xFmt ? xFmt(x) : String(x);
      ch.g.appendChild(t);
    });
    yTicks.forEach((y) => {
      const py = ch.yS(y);
      ch.g.appendChild(svgEl("line", { x1: ch.p.l, y1: py, x2: ch.p.l + ch.iw, y2: py, class: "grid-line" }));
      const t = svgEl("text", { x: ch.p.l - 8, y: py + 4, class: "axis-label", "text-anchor": "end" });
      t.textContent = yFmt ? yFmt(y) : String(y);
      ch.g.appendChild(t);
    });
  }
  function pathFrom(pts) {
    return pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(2) + "," + p[1].toFixed(2)).join(" ");
  }
  function polar(cx, cy, r, day, lap) {
    const th = (2 * Math.PI * day) / lap;
    return [cx + r * Math.sin(th), cy - r * Math.cos(th)];
  }
  function arcPath(cx, cy, r, d0, d1, lap) {
    const sweep = d1 - d0;
    if (sweep <= 0) return "";
    if (sweep / lap > 0.499) {
      const mid = d0 + sweep / 2;
      return arcPath(cx, cy, r, d0, mid, lap) + " " + arcPath(cx, cy, r, mid, d1, lap).replace(/^M[^A]+/, "");
    }
    const [x0, y0] = polar(cx, cy, r, d0, lap);
    const [x1, y1] = polar(cx, cy, r, d1, lap);
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }

  /* ---------- clock ---------- */
  const ORANGE = "#f7931a";
  const CLOCK = { vw: 1100, vh: 940, cx: 540, cy: 480 };

  function fmtMonYear(iso) {
    if (!iso) return "—";
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const [y, m] = iso.split("-").map(Number);
    return months[m - 1] + " " + y;
  }
  function estimateTextWidth(lines, fontSize) {
    let max = 0;
    for (const line of lines) max = Math.max(max, line.length * fontSize * 0.62);
    return max;
  }
  function boxHeight(lines, fontSize) {
    return lines.length * (fontSize + 2) + 2;
  }
  function diamondPoints(x, y, s) {
    return x.toFixed(1) + "," + (y - s).toFixed(1) + " " +
      (x + s).toFixed(1) + "," + y.toFixed(1) + " " +
      x.toFixed(1) + "," + (y + s).toFixed(1) + " " +
      (x - s).toFixed(1) + "," + y.toFixed(1);
  }
  function clockAngle(x, y, cx, cy) {
    return Math.atan2(x - cx, -(y - cy));
  }
  function segLength(s) {
    return Math.hypot(s[2] - s[0], s[3] - s[1]);
  }
  function orient(ax, ay, bx, by, cx, cy) {
    const v = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(v) < 1e-7) return 0;
    return v > 0 ? 1 : -1;
  }
  function pointOnSeg(ax, ay, bx, by, px, py) {
    const eps = 1e-6;
    return px >= Math.min(ax, bx) - eps && px <= Math.max(ax, bx) + eps &&
      py >= Math.min(ay, by) - eps && py <= Math.max(ay, by) + eps;
  }
  function segmentsCross(a, b) {
    if (segLength(a) < 0.75 || segLength(b) < 0.75) return false;
    const [x1, y1, x2, y2] = a, [x3, y3, x4, y4] = b;
    const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.75;
    const A1 = [x1, y1], A2 = [x2, y2], B1 = [x3, y3], B2 = [x4, y4];
    // Shared endpoints are joints, not crossings.
    if (near(A1, B1) || near(A1, B2) || near(A2, B1) || near(A2, B2)) return false;
    const o1 = orient(x1, y1, x2, y2, x3, y3);
    const o2 = orient(x1, y1, x2, y2, x4, y4);
    const o3 = orient(x3, y3, x4, y4, x1, y1);
    const o4 = orient(x3, y3, x4, y4, x2, y2);
    if (o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0) return o1 !== o2 && o3 !== o4;
    // Collinear overlap (interior).
    if (o1 === 0 && o2 === 0 && o3 === 0 && o4 === 0) {
      const overlap =
        (pointOnSeg(x1, y1, x2, y2, x3, y3) && !near(A1, B1) && !near(A2, B1)) ||
        (pointOnSeg(x1, y1, x2, y2, x4, y4) && !near(A1, B2) && !near(A2, B2)) ||
        (pointOnSeg(x3, y3, x4, y4, x1, y1) && !near(B1, A1) && !near(B2, A1)) ||
        (pointOnSeg(x3, y3, x4, y4, x2, y2) && !near(B1, A2) && !near(B2, A2));
      return overlap;
    }
    return false;
  }
  function auditLeaderSegments(leaders) {
    const pairs = [];
    for (let i = 0; i < leaders.length; i++) {
      for (let j = i + 1; j < leaders.length; j++) {
        const A = leaders[i], B = leaders[j];
        A.segs.forEach((sa, ia) => {
          B.segs.forEach((sb, ib) => {
            if (segmentsCross(sa, sb)) {
              pairs.push({ a: A.name, b: B.name, ia, ib, sa, sb });
            }
          });
        });
      }
    }
    return { count: leaders.length, intersections: pairs.length, pairs };
  }
  function publishLeaderAudit(svg, audit) {
    svg.setAttribute("data-leader-audit", JSON.stringify({
      mode: state.mode,
      intersections: audit.intersections,
      count: audit.count,
      pairs: audit.pairs,
    }));
    let el = document.getElementById("leader-audit");
    if (!el) {
      el = document.createElement("pre");
      el.id = "leader-audit";
      el.setAttribute("hidden", "");
      const wrap = $("clock-wrap") || svg.parentNode;
      if (wrap) wrap.appendChild(el);
    }
    el.textContent = JSON.stringify({
      mode: state.mode,
      intersections: audit.intersections,
      count: audit.count,
      pairs: audit.pairs,
    });
  }

  function layoutClockCallouts(svg, cx, cy, VW, VH, items) {
    const FONT = 12;
    const GAP = 12;
    const PAD = 18;
    const TOP_BAND = 0.7;
    const ROUTING_R = 232 + 28;
    const TRACK_W = 16;
    const recs = items.map((it) => {
      const angle = clockAngle(it.x, it.y, cx, cy);
      let sector;
      if (angle >= -TOP_BAND && angle <= 0) sector = "topLeft";
      else if (angle > 0 && angle <= TOP_BAND) sector = "topRight";
      else if (angle < 0) sector = "left";
      else sector = "right";
      const fontSize = it.fontSize || FONT;
      return Object.assign({
        angle, sector, fontSize,
        w: estimateTextWidth(it.lines, fontSize),
        h: boxHeight(it.lines, fontSize),
        name: (it.lines && it.lines[0]) || it.kind || "mark",
      }, it);
    });
    const groups = { topLeft: [], topRight: [], left: [], right: [] };
    recs.forEach((r) => groups[r.sector].push(r));

    function sortByDotY(list) {
      list.sort((a, b) => (a.y - b.y) || (a.x - b.x));
    }
    function packDown(list, y0, xFor, anchor) {
      let y = y0;
      list.forEach((r) => {
        r.anchor = anchor;
        r.ay = y + r.h / 2;
        r.ax = xFor(r);
        y = r.ay + r.h / 2 + GAP;
      });
    }
    function shiftBlock(list, dy) { list.forEach((r) => { r.ay += dy; }); }
    function clampBlock(list) {
      if (!list.length) return;
      const top = Math.min.apply(null, list.map((r) => r.ay - r.h / 2));
      if (top < PAD) shiftBlock(list, PAD - top);
      const bot = Math.max.apply(null, list.map((r) => r.ay + r.h / 2));
      if (bot > VH - PAD) shiftBlock(list, (VH - PAD) - bot);
    }
    function stubAt(r) {
      return [cx + ROUTING_R * Math.sin(r.angle), cy - ROUTING_R * Math.cos(r.angle)];
    }

    function placeTop(list, side) {
      if (!list.length) return;
      // Vertical label order follows the anchor-dot y. Track x follows
      // stub x so the fan from the routing circle cannot cross when a
      // lower dot sits on a ray further to one side (blocks-mode 2018).
      sortByDotY(list);
      const n = list.length;
      const stubs = list.map(stubAt);
      const anchor = side === "left" ? "end" : "start";
      // Leftmost stub → leftmost track, rightmost stub → rightmost track.
      const byStubX = list.slice().sort((a, b) => stubAt(a)[0] - stubAt(b)[0]);
      const inner = side === "left"
        ? Math.min.apply(null, stubs.map((s) => s[0])) - 20
        : Math.max.apply(null, stubs.map((s) => s[0])) + 20;
      byStubX.forEach((r, k) => {
        r.style = "top";
        r.trackX = side === "left"
          ? inner - (n - 1 - k) * TRACK_W
          : inner + k * TRACK_W;
      });
      packDown(list, PAD + 4, (r) => r.trackX, anchor);
      clampBlock(list);
    }

    function placeSide(list, side) {
      if (!list.length) return;
      // Labels stay in anchor-dot y order. Tracks are assigned in stub-y
      // order (lowest stub = outermost track) so outbound horizontals never
      // have to cross a neighbour's vertical. An inverted item (high dot,
      // low stub) therefore gets the outside track and climbs around.
      const stubY = (r) => stubAt(r)[1];
      const byDot = list.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
      const byStub = list.slice().sort((a, b) => (stubY(a) - stubY(b)) || (a.x - b.x));
      const n = list.length;
      const stubs = list.map(stubAt);
      const anchor = side === "left" ? "end" : "start";
      const base = side === "left"
        ? Math.min.apply(null, stubs.map((s) => s[0])) - 22
        : Math.max.apply(null, stubs.map((s) => s[0])) + 22;
      byStub.forEach((r, k) => {
        r.style = "side";
        r.trackX = side === "left" ? base - k * TRACK_W : base + k * TRACK_W;
      });
      const total = byDot.reduce((s, r) => s + r.h + GAP, 0) - GAP;
      const midY = byDot.reduce((s, r) => s + r.y, 0) / list.length;
      let y0 = midY - total / 2;
      const topLimit = 175;
      if (y0 < topLimit) y0 = topLimit;
      if (y0 + total > VH - PAD) y0 = Math.max(topLimit, VH - PAD - total);
      packDown(byDot, y0, (r) => r.trackX, anchor);
      clampBlock(byDot);
      // Rewire the group's array to pack order so later logic can ignore it.
    }

    placeTop(groups.topLeft, "left");
    placeTop(groups.topRight, "right");
    placeSide(groups.left, "left");
    placeSide(groups.right, "right");

    const leaders = [];
    recs.forEach((r) => {
      const [sx, sy] = stubAt(r);
      const segs = [];
      segs.push([r.x, r.y, sx, sy]);
      if (r.style === "side") {
        if (Math.abs(r.trackX - sx) >= 0.75) segs.push([sx, sy, r.trackX, sy]);
        if (Math.abs(sy - r.ay) >= 0.75) segs.push([r.trackX, sy, r.trackX, r.ay]);
      } else {
        if (Math.abs(sx - r.trackX) >= 0.75 || Math.abs(sy - r.ay) >= 0.75) {
          segs.push([sx, sy, r.trackX, r.ay]);
        }
      }
      r.segs = segs;

      const d = ["M " + r.x.toFixed(1) + " " + r.y.toFixed(1)]
        .concat(segs.map((s) => "L " + s[2].toFixed(1) + " " + s[3].toFixed(1)))
        .join(" ");
      svg.appendChild(svgEl("path", {
        d, fill: "none", stroke: r.color, "stroke-width": 1, opacity: 0.7,
        "stroke-linejoin": "round", "stroke-linecap": "round",
        "data-leader": r.name,
      }));

      const nLines = r.lines.length;
      const halo = "filter: drop-shadow(0 0 5px #080c14) drop-shadow(0 1px 3px #080c14);";
      r.lines.forEach((line, i) => {
        const t = svgEl("text", {
          x: r.ax,
          y: r.ay + (i - (nLines - 1) / 2) * (r.fontSize + 2),
          fill: r.color,
          "font-size": r.fontSize,
          "font-weight": i === 0 ? 600 : 500,
          "font-family": "Instrument Sans, sans-serif",
          "text-anchor": r.anchor,
          "dominant-baseline": "middle",
          style: halo,
        });
        if (r.id && i === 0) t.setAttribute("id", r.id);
        t.textContent = line;
        svg.appendChild(t);
      });
      leaders.push({ name: r.name, kind: r.kind, segs });
    });

    const audit = auditLeaderSegments(leaders);
    publishLeaderAudit(svg, audit);
  }

  function todayProgress() {
    const data = state.data;
    if (state.mode === "blocks") {
      if (!data.blocks || !data.blocks.clock || !data.blocks.clock.rings[2]) return null;
      const lowH = data.blocks.clock.rings[2].lowHeight;
      const h = state.blockHeight;
      return h ? h - lowH : null;
    }
    return daysBetween(data.lows[2].date, todayISO());
  }

  function drawClock(animate) {
    const data = state.data;
    const svg = $("clock");
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const { vw: VW, vh: VH, cx, cy } = CLOCK;
    svg.setAttribute("viewBox", "0 0 " + VW + " " + VH);
    let lap, rings, todayVal, topLo, topHi;
    const ringR = [118, 175, 232];
    const blocksOk = data.blocks && data.blocks.clock;
    if (state.mode === "blocks" && blocksOk) {
      const c = data.blocks.clock;
      lap = c.lap;
      rings = c.rings.map((r, i) => Object.assign({ r: ringR[i] }, r));
      todayVal = todayProgress();
      topLo = 153768; topHi = 160864;
    } else {
      if (state.mode === "blocks" && !blocksOk) state.mode = "days";
      lap = 1434;
      rings = [
        { name: "2015–2018", r: ringR[0], climb: 1068, end: daysBetween(data.lows[0].date, data.lows[1].date) },
        { name: "2018–2022", r: ringR[1], climb: 1061, end: daysBetween(data.lows[1].date, data.lows[2].date) },
        { name: "2022–now", r: ringR[2], climb: 1050, end: daysBetween(data.lows[2].date, data.lows[3].date) },
      ];
      todayVal = todayProgress();
      topLo = 1050; topHi = 1068;
    }
    const useBlocks = state.mode === "blocks" && blocksOk;

    rings.forEach((ring) => {
      svg.appendChild(svgEl("circle", { cx, cy, r: ring.r, fill: "none", stroke: "#223044", "stroke-width": 18, opacity: 0.7 }));
    });

    const wedge = [];
    for (let d = topLo; d <= topHi; d += Math.max(1, Math.round((topHi - topLo) / 24))) {
      const [x, y] = polar(cx, cy, 268, d, lap);
      wedge.push((wedge.length ? "L" : "M") + x.toFixed(1) + "," + y.toFixed(1));
    }
    const [ix, iy] = polar(cx, cy, 95, topHi, lap);
    wedge.push("L" + ix.toFixed(1) + "," + iy.toFixed(1));
    for (let d = topHi; d >= topLo; d -= Math.max(1, Math.round((topHi - topLo) / 24))) {
      const [x, y] = polar(cx, cy, 95, d, lap);
      wedge.push("L" + x.toFixed(1) + "," + y.toFixed(1));
    }
    wedge.push("Z");
    svg.appendChild(svgEl("path", { d: wedge.join(" "), fill: GREEN, opacity: 0.09 }));

    // Dashed crosshairs only — event labels replace the old compass text near 12 and 9.
    [0, lap * 0.25, lap * 0.5, lap * 0.75].forEach((day) => {
      const [x0, y0] = polar(cx, cy, 70, day, lap);
      const [x1, y1] = polar(cx, cy, 258, day, lap);
      svg.appendChild(svgEl("line", { x1: x0, y1: y0, x2: x1, y2: y1, stroke: "#223044", "stroke-dasharray": "4 5", "stroke-width": 1 }));
    });

    const drawn = [];
    rings.forEach((ring) => {
      const climb = svgEl("path", { d: arcPath(cx, cy, ring.r, 0, ring.climb, lap), fill: "none", stroke: GREEN, "stroke-width": 16 });
      const decl = svgEl("path", { d: arcPath(cx, cy, ring.r, ring.climb, ring.end, lap), fill: "none", stroke: RED, "stroke-width": 16 });
      svg.appendChild(climb); svg.appendChild(decl);
      drawn.push(climb, decl);
      if (ring.name === "2022–now" && todayVal != null && todayVal > ring.end) {
        const tail = svgEl("path", { d: arcPath(cx, cy, ring.r, ring.end, todayVal, lap), fill: "none", stroke: GREY, "stroke-width": 16, opacity: 0.75 });
        svg.appendChild(tail);
        drawn.push(tail);
      }
      const [nx, ny] = polar(cx, cy, ring.r, lap / 2, lap);
      const label = svgEl("text", { x: nx, y: ny, fill: "#fff", "font-size": 13, "font-weight": 600, "font-family": "Instrument Sans, sans-serif", "text-anchor": "middle", "dominant-baseline": "middle", style: "filter: drop-shadow(0 0 5px #080c14) drop-shadow(0 1px 3px #080c14);" });
      label.textContent = ring.name;
      svg.appendChild(label);
    });

    const fmtProg = (v) => useBlocks ? (fmtInt(v) + " blk") : ("day " + fmtInt(v));
    const callouts = [];

    function markDot(x, y, opts) {
      const attrs = {
        cx: x, cy: y, r: opts.r || 6,
        fill: opts.fill, stroke: opts.stroke, "stroke-width": opts.sw || 2,
      };
      if (opts.id) attrs.id = opts.id;
      svg.appendChild(svgEl("circle", attrs));
    }
    function markDiamond(x, y, opts) {
      const el = svgEl("polygon", {
        points: diamondPoints(x, y, opts.s || 6),
        fill: opts.fill, stroke: opts.stroke, "stroke-width": opts.sw || 1.5,
      });
      if (opts.dash) el.setAttribute("stroke-dasharray", opts.dash);
      svg.appendChild(el);
    }

    // Cycle lows. 2015 origin sits inside the first ring at 12 o'clock.
    const lowMarks = [{
      low: data.lows[0], v: 0, r: 80,
      lines: [
        data.lows[0].cycle + " low  ·  " + fmtMDY(data.lows[0].date),
        fmtUSD(data.lows[0].price) + "  ·  clock origin",
      ],
    }];
    rings.forEach((ring, i) => {
      const low = data.lows[i + 1];
      if (!low) return;
      const unconfirmed = low.confirmed === false;
      const title = unconfirmed
        ? low.cycle + " candidate  ·  " + fmtMDY(low.date)
        : low.cycle + " low  ·  " + fmtMDY(low.date);
      const sub = fmtUSD(low.price) + "  ·  " + fmtProg(ring.end) + (unconfirmed ? "  ·  unconfirmed" : "");
      lowMarks.push({ low, v: ring.end, r: ring.r, lines: [title, sub] });
    });
    lowMarks.forEach((m) => {
      const [px, py] = polar(cx, cy, m.r, m.v, lap);
      markDot(px, py, { fill: "#fff", stroke: RED });
      callouts.push({ x: px, y: py, color: RED, lines: m.lines, kind: "low" });
    });

    // Cycle highs on each ring (2013 top is before the 2015 origin — not on any ring).
    const tops = data.tops || [];
    rings.forEach((ring, i) => {
      const top = tops[i + 1];
      if (!top) return;
      const [px, py] = polar(cx, cy, ring.r, ring.climb, lap);
      markDot(px, py, { fill: GREEN, stroke: "#0c1a14", r: 6, sw: 1.5 });
      callouts.push({
        x: px, y: py, color: GREEN, kind: "top",
        lines: ["Top  ·  " + fmtMDY(top.date) + "  ·  " + fmtUSD(top.price)],
      });
    });

    // Halvings that fall on a drawn ring. 2012-11-28 is before the 2015 origin.
    const halvingEvents = [
      { date: "2016-07-09", height: 420000, est: false },
      { date: "2020-05-11", height: 630000, est: false },
      { date: "2024-04-20", height: 840000, est: false },
      { date: "2028-04-09", height: 1050000, est: true },
    ];
    const lowStarts = useBlocks
      ? (data.blocks.lows || []).map((l) => l.height)
      : data.lows.map((l) => l.date);
    halvingEvents.forEach((hv) => {
      let ringIndex = -1;
      let v = null;
      for (let i = 0; i < rings.length; i++) {
        const start = lowStarts[i];
        if (start == null) continue;
        const next = lowStarts[i + 1];
        const onThis = useBlocks ? (hv.height >= start) : (hv.date >= start);
        const onLater = (i < 2 && next != null) && (useBlocks ? hv.height >= next : hv.date >= next);
        if (onThis && !onLater) {
          ringIndex = i;
          v = useBlocks ? (hv.height - start) : daysBetween(start, hv.date);
        }
      }
      if (ringIndex < 0 || v == null) return;
      const [px, py] = polar(cx, cy, rings[ringIndex].r, v, lap);
      if (hv.est) {
        markDiamond(px, py, { s: 7, fill: "none", stroke: ORANGE, sw: 1.7, dash: "3 2" });
        callouts.push({ x: px, y: py, color: ORANGE, kind: "halving", lines: ["Halving  ·  " + fmtMonYear(hv.date) + "  ·  est."] });
      } else {
        markDiamond(px, py, { s: 6, fill: ORANGE, stroke: "#3a2208", sw: 1.2 });
        callouts.push({ x: px, y: py, color: ORANGE, kind: "halving", lines: ["Halving  ·  " + fmtMonYear(hv.date)] });
      }
    });

    if (todayVal != null) {
      // Sit just outside the outer ring so the gold "now" mark does not cover the 2026 low.
      const [sx, sy] = polar(cx, cy, 248, todayVal, lap);
      markDot(sx, sy, { r: 8, fill: GOLD, stroke: "#111", sw: 2, id: "clock-today" });
      callouts.push({
        x: sx, y: sy, color: GOLD, kind: "today", id: "clock-today-label",
        lines: [useBlocks ? ("TODAY  ·  block +" + fmtInt(todayVal)) : ("TODAY  ·  day " + fmtInt(todayVal))],
        fontSize: 13,
      });
    }

    layoutClockCallouts(svg, cx, cy, VW, VH, callouts);

    [["1 lap =", GREY, 13, -16], [useBlocks ? "212,612 blocks" : "1,434 days", "#fff", 20, 10], [useBlocks ? "low → low" : "low → low", GREY, 13, 30]].forEach(([txt, fill, size, dy]) => {
      const t = svgEl("text", { x: cx, y: cy + dy, fill, "font-size": size, "font-weight": size > 16 ? 700 : 400, "text-anchor": "middle", "font-family": "Instrument Sans, sans-serif" });
      t.textContent = txt;
      svg.appendChild(t);
    });

    if (animate) requestAnimationFrame(() => drawn.forEach((el, i) => animateStroke(el, 1400, 180 + i * 180)));

    const lows = data.lows, allTops = data.tops;
    const joind = (arr) => arr.map((n) => fmtInt(n)).join(" · ");
    if (useBlocks) {
      const iv = data.blocks && data.blocks.intervals;
      const l2t = (iv && iv.low_to_top ? iv.low_to_top : []).map((r) => r.blocks);
      const t2l = (iv && iv.top_to_low ? iv.top_to_low : []).map((r) => r.blocks);
      const l2l = (iv && iv.low_to_low ? iv.low_to_low : []).map((r) => r.blocks);
      const candB = l2l[l2l.length - 1];
      const priorClimb = (l2t.length >= 2) ? Math.min(l2t[l2t.length - 2], l2t[l2t.length - 3] || l2t[l2t.length - 2]) : null;
      const climbEarly = (priorClimb != null && l2t.length) ? (priorClimb - l2t[l2t.length - 1]) : null;
      $("clock-stats").innerHTML = [
        ["Low → top", joind(l2t) + " blk", climbEarly != null ? ("2025 climb was " + fmtInt(climbEarly) + " blocks early vs the prior window") : ""],
        ["Top → next low", joind(t2l.slice(0, -1)) + " blk", "Candidate 2026 low at " + fmtInt(t2l[t2l.length - 1]) + " blocks — unconfirmed"],
        ["Low → low", joind(l2l.slice(0, -1)) + " blk", "If " + fmtMDY(lows[lows.length - 1].date) + " stands: " + fmtInt(candB) + " blocks"],
      ].map(([l, v, s]) => `<div class="stat"><div class="lbl">${l}</div><div class="val">${v}</div><div class="sub">${s}</div></div>`).join("");
    } else {
      const l2t = [0, 1, 2].map((i) => daysBetween(lows[i].date, allTops[i + 1].date));
      const t2l = allTops.map((tp, i) => daysBetween(tp.date, lows[i].date));
      const l2l = lows.slice(1).map((lo, i) => daysBetween(lows[i].date, lo.date));
      const candD = l2l[l2l.length - 1];
      const avg = 1434;
      const delta = candD - avg;
      const deltaTxt = delta === 0
        ? "in line with the 1,434-day average"
        : (fmtInt(Math.abs(delta)) + (delta > 0 ? " days past the 1,434-day average" : " days early"));
      $("clock-stats").innerHTML = [
        ["Low → top", joind(l2t) + " days", "2025 top was 11 days early vs the prior window"],
        ["Top → next low", joind(t2l.slice(0, -1)) + " days", "Candidate 2026 low at " + fmtInt(t2l[t2l.length - 1]) + " days — unconfirmed"],
        ["Low → low", joind(l2l.slice(0, -1)) + " days", "If " + fmtMDY(lows[lows.length - 1].date) + " stands: " + fmtInt(candD) + " days, " + deltaTxt],
      ].map(([l, v, s]) => `<div class="stat"><div class="lbl">${l}</div><div class="val">${v}</div><div class="sub">${s}</div></div>`).join("");
    }
  }


  /* ---------- charts ---------- */
  function drawHalving(animate) {
    const data = state.data;
    const svg = $("halving");
    const useBlocks = state.mode === "blocks";
    const series = data.halving_paths.map((hp) => {
      if (!hp.path.length) return null;
      const zero = hp.path.find((p) => p.d === 0);
      const base = hp.base || (zero && zero.c) || hp.path[0].c;
      return {
        era: hp.era, halving: hp.halving, color: ERA_COLORS[hp.era], base,
        pts: hp.path.map((p) => ({
          x: useBlocks ? (p.b != null ? p.b : (p.d >= 0 ? Math.round(p.d * 144.5) : null)) : p.d,
          d: p.d, b: p.b, date: p.date, c: p.c, mult: p.c / base,
        })).filter((p) => p.x != null),
      };
    }).filter(Boolean);

    const x0 = useBlocks ? 0 : -600, x1 = useBlocks ? 140000 : 1460;
    const y0 = Math.log10(useBlocks ? 0.35 : 0.15), y1 = Math.log10(useBlocks ? 120 : 50);
    const ch = makeChart(svg, { w: 960, h: 460, x0, x1, y0, y1, pad: { l: 72, r: 18, t: 28, b: 46 } });
    const band = (a, b, color, alpha) => {
      ch.g.appendChild(svgEl("rect", { x: ch.xS(a), y: ch.p.t, width: Math.max(1, ch.xS(b) - ch.xS(a)), height: ch.ih, fill: color, opacity: alpha || 0.12 }));
    };
    if (useBlocks) { band(77901, 79774, GREEN); band(128910, 134133, RED); }
    else {
      band(-542, -513, "#b794f4", 0.16);
      band(526, 548, GREEN);
      band(908, 937, GOLD, 0.14);
    }

    const xTicks = useBlocks ? [0, 21000, 62280, 79000, 105000, 140000] : [-542, 0, 534, 802, 933, 1200, 1460];
    drawAxes(ch, xTicks, [0.5, 1, 2, 5, 10, 20, 50, 100].map(Math.log10),
      (x) => useBlocks ? (x >= 1000 ? Math.round(x / 1000) + "k" : String(x)) : String(x),
      (y) => { const m = Math.pow(10, y); return (m >= 1 ? m.toFixed(0) : m.toFixed(1)) + "×"; });

    const labelBand = (x, text, fill) => {
      const t = svgEl("text", { x: ch.xS(x), y: ch.p.t + 14, fill, "font-size": 10, "text-anchor": "middle", "font-family": "IBM Plex Mono, monospace" });
      t.textContent = text;
      ch.g.appendChild(t);
    };
    if (useBlocks) {
      labelBand(78800, "TOP WINDOW 77.9–79.8k blk", GREEN);
      labelBand(131500, "LOW WINDOW 128.9–134.1k", RED);
    } else {
      labelBand(-527, "LOW BEFORE H  513–542d", "#d6bcfa");
      labelBand(537, "TOP  526–548d", GREEN);
      labelBand(922, "NEXT LOW  15 Oct–13 Nov", GOLD);
    }

    const paths = [];
    series.forEach((s) => {
      const pts = s.pts.filter((p) => p.x >= x0 && p.x <= x1).map((p) => [ch.xS(p.x), ch.yS(Math.log10(Math.max(p.mult, 0.2)))]);
      const line = svgEl("path", { d: pathFrom(pts), fill: "none", stroke: s.color, "stroke-width": s.era === "2024" ? 2.6 : 1.8, opacity: s.era === "2012" ? 0.55 : 0.95 });
      ch.g.appendChild(line);
      paths.push(line);
    });

    const topX = useBlocks ? { "2012": 62280, "2016": 79774, "2020": 79067, "2024": 77901 } : { "2012": 367, "2016": 526, "2020": 548, "2024": 534 };
    series.forEach((s) => {
      const tx = topX[s.era];
      const pt = s.pts.reduce((best, p) => Math.abs(p.x - tx) < Math.abs(best.x - tx) ? p : best, s.pts[0]);
      if (pt) ch.g.appendChild(svgEl("circle", { cx: ch.xS(pt.x), cy: ch.yS(Math.log10(pt.mult)), r: 4.5, fill: s.color, stroke: "#080c14", "stroke-width": 1.5 }));
    });

    data.halvings.forEach((h, i) => {
      const low = data.lows[i];
      const s = series.find((row) => row.era === h.name);
      if (!low || !s) return;
      const x = useBlocks
        ? (data.blocks.lows[i].height - data.blocks.halvings[i].height)
        : daysBetween(h.date, low.date);
      const mult = low.price / s.base;
      if (x < x0 || x > x1 || !(mult > 0)) return;
      const px = ch.xS(x);
      const py = ch.yS(Math.log10(Math.max(mult, 0.2)));
      ch.g.appendChild(svgEl("circle", { cx: px, cy: py, r: 4.5, fill: RED, stroke: "#080c14", "stroke-width": 1.5 }));
      const tag = useBlocks
        ? (fmtInt(Math.round(x)) + " blk")
        : (fmtInt(x) + "d after H");
      const prefix = low.confirmed === false ? low.cycle + " candidate low" : low.cycle + " low";
      const goLeft = px > 700;
      svgCallout(svg, px, py, px + (goLeft ? -8 : 8), py - 10, [
        prefix + "  ·  " + fmtMDY(low.date),
        fmtUSD(low.price) + "  ·  " + tag,
      ], RED, goLeft ? "end" : "start", 10);
    });

    const cur = series.find((s) => s.era === "2024");
    if (cur) {
      const price = priceNow() || cur.pts[cur.pts.length - 1].c;
      const mult = price / cur.base;
      const x = useBlocks && state.blockHeight ? state.blockHeight - 840000 : daysBetween(cur.halving, todayISO());
      ch.g.appendChild(svgEl("circle", { cx: ch.xS(Math.min(Math.max(x, x0), x1)), cy: ch.yS(Math.log10(Math.max(mult, 0.2))), r: 6, fill: GOLD, stroke: "#111", "stroke-width": 1.5, id: "halving-today" }));
    }

    $("halving-legend").innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${s.era} era · halved ${s.halving}</span>`).join("") + `<span><i style="background:${RED}"></i>cycle lows</span>` + `<span><i style="background:${GOLD}"></i>today</span>`;

    const tip = $("halving-tip");
    const overlay = svgEl("rect", { x: ch.p.l, y: ch.p.t, width: ch.iw, height: ch.ih, fill: "transparent" });
    ch.g.appendChild(overlay);
    overlay.addEventListener("mousemove", (ev) => {
      const rect = svg.getBoundingClientRect();
      const xPx = (ev.clientX - rect.left) * (960 / rect.width);
      const xv = (xPx - ch.p.l) / ch.iw * (x1 - x0) + x0;
      const rows = series.map((s) => {
        const pt = s.pts.reduce((best, p) => Math.abs(p.x - xv) < Math.abs(best.x - xv) ? p : best, s.pts[0]);
        return `${s.era}: ${pt.mult.toFixed(2)}×  (${fmtUSD(pt.c)})`;
      });
      tip.hidden = false;
      tip.style.left = (ev.clientX - $("halving-wrap").getBoundingClientRect().left) + "px";
      tip.style.top = (ev.clientY - $("halving-wrap").getBoundingClientRect().top) + "px";
      tip.innerHTML = `<strong>${useBlocks ? ("+" + fmtInt(Math.round(xv)) + " blk") : ("Day " + Math.round(xv))}</strong><br>` + rows.join("<br>");
    });
    overlay.addEventListener("mouseleave", () => { tip.hidden = true; });
    if (animate) paths.forEach((el, i) => animateStroke(el, 1600, i * 160));
  }

  function drawDrawdown(animate) {
    const data = state.data;
    const svg = $("drawdown");
    const x0 = 0, x1 = 450, y0 = -95, y1 = 5;
    const ch = makeChart(svg, { w: 960, h: 440, x0, x1, y0, y1, pad: { l: 58, r: 20, t: 18, b: 50 } });
    const candDd = (data.patterns.drawdowns || [])[3];
    const candDay = candDd ? daysBetween(data.tops[3].date, data.lows[3].date) : 411;
    const candPct = candDd ? Math.round(candDd.drawdown_pct) : -56;
    const xTicks = [0, 90, 180, 360, 410, candDay, 450].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
    const yTicks = [0, -20, -40, candPct, -77, -87].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => b - a);
    drawAxes(ch, xTicks, yTicks, (x) => String(x), (y) => y + "%");
    const paths = [];
    data.top_dd_paths.forEach((tp) => {
      const pts = tp.path.filter((p) => p.d <= x1).map((p) => [ch.xS(p.d), ch.yS(p.dd_close)]);
      const line = svgEl("path", { d: pathFrom(pts), fill: "none", stroke: ERA_COLORS[tp.cycle], "stroke-width": tp.cycle === "2025" ? 2.6 : 1.8 });
      ch.g.appendChild(line);
      paths.push(line);
    });
    (data.patterns.drawdowns || []).forEach((row, i) => {
      const top = data.tops[i];
      const low = data.lows[i];
      if (!top || !low) return;
      const d = daysBetween(top.date, low.date);
      if (d < x0 || d > x1) return;
      const px = ch.xS(d);
      const py = ch.yS(row.drawdown_pct);
      ch.g.appendChild(svgEl("circle", { cx: px, cy: py, r: 4.5, fill: RED, stroke: "#080c14", "stroke-width": 1.5 }));
      const prefix = low.confirmed === false ? low.cycle + " candidate low" : low.cycle + " low";
      const lines = [
        prefix + "  ·  " + fmtMDY(low.date),
        fmtUSD(low.price) + "  ·  " + row.drawdown_pct.toFixed(1) + "%  ·  day " + fmtInt(d),
      ];
      // Two-line labels, fanned so the 2015/2018/2022 troughs at the right edge do not overflow or overlap
      const layouts = [
        { dx: -8, dy: -16, anchor: "end" },    // 2015: above-left (dot is near the right edge)
        { dx: -8, dy: 22, anchor: "end" },     // 2018: below-left
        { dx: -8, dy: -28, anchor: "end" },    // 2022: further above-left
        { dx: -8, dy: -18, anchor: "end" },    // 2026 candidate: above-left (may sit near the right edge)
      ];
      const off = layouts[i] || { dx: 8, dy: -12, anchor: "start" };
      svgCallout(svg, px, py, px + off.dx, py + off.dy, lines, RED, off.anchor, 10);
    });

    const day = daysBetween("2025-10-06", todayISO());
    const dd = (priceNow() / TOP_PX - 1) * 100;
    ch.g.appendChild(svgEl("circle", { cx: ch.xS(Math.min(day, x1)), cy: ch.yS(dd), r: 6, fill: GOLD, stroke: "#111", "stroke-width": 1.5, id: "dd-today" }));
    $("dd-legend").innerHTML = data.top_dd_paths.map((tp) => `<span><i style="background:${ERA_COLORS[tp.cycle]}"></i>${tp.cycle} top · ${tp.top} · ${fmtUSD(tp.top_price)}</span>`).join("") + `<span><i style="background:${RED}"></i>cycle lows</span>` + `<span><i style="background:${GOLD}"></i>today ${fmtPct(dd)}</span>`;
    const tip = $("dd-tip");
    const overlay = svgEl("rect", { x: ch.p.l, y: ch.p.t, width: ch.iw, height: ch.ih, fill: "transparent" });
    ch.g.appendChild(overlay);
    overlay.addEventListener("mousemove", (ev) => {
      const rect = svg.getBoundingClientRect();
      const xPx = (ev.clientX - rect.left) * (960 / rect.width);
      const d = Math.round((xPx - ch.p.l) / ch.iw * (x1 - x0) + x0);
      const rows = data.top_dd_paths.map((tp) => {
        const pt = tp.path.reduce((best, p) => Math.abs(p.d - d) < Math.abs(best.d - d) ? p : best, tp.path[0]);
        return `${tp.cycle}: ${pt.dd_close.toFixed(1)}% close / ${pt.dd_low.toFixed(1)}% wick`;
      });
      tip.hidden = false;
      tip.style.left = (ev.clientX - $("dd-wrap").getBoundingClientRect().left) + "px";
      tip.style.top = (ev.clientY - $("dd-wrap").getBoundingClientRect().top) + "px";
      tip.innerHTML = `<strong>Day ${d} after top</strong><br>` + rows.join("<br>");
    });
    overlay.addEventListener("mouseleave", () => { tip.hidden = true; });
    if (animate) paths.forEach((el, i) => animateStroke(el, 1500, i * 140));
  }

  function currentWMA() {
    const weeks = state.data.weeklyCloses.map((w) => ({ date: w.date, close: w.close }));
    const px = priceNow();
    if (px && weeks.length) {
      const we = weekEndISO(todayISO());
      const last = weeks[weeks.length - 1];
      if (last.date === we) last.close = px;
      else if (last.date < we) weeks.push({ date: we, close: px });
    }
    const slice = weeks.slice(-200);
    const wma = slice.reduce((s, w) => s + w.close, 0) / slice.length;
    return { wma, weeks };
  }

  function drawWMA(animate) {
    const data = state.data;
    const svg = $("wma");
    const { wma, weeks } = currentWMA();
    const rows = weeks.map((w) => ({ date: w.date, close: w.close, wma: null }));
    // reuse stored wma for historical weeks; last point uses live wma
    const stored = {};
    data.wma200_weekly.forEach((w) => { stored[w.date] = w; });
    rows.forEach((r) => {
      if (stored[r.date]) r.wma = stored[r.date].wma;
    });
    rows[rows.length - 1].wma = wma;
    // fill missing wma via fallback to stored neighbor
    const usable = rows.filter((r) => r.wma);
    if (!usable.length) return;
    const x0 = parseISO(usable[0].date);
    const x1 = parseISO(usable[usable.length - 1].date);
    const y0 = Math.log10(0.45), y1v = Math.log10(18);
    const ch = makeChart(svg, { w: 960, h: 440, x0, x1, y0, y1: y1v, pad: { l: 54, r: 16, t: 18, b: 42 } });
    const years = [];
    for (let y = 2016; y <= 2026; y += 2) years.push(Date.UTC(y, 0, 1));
    drawAxes(ch, years, [0.5, 1, 2, 4, 8, 16].map(Math.log10), (x) => String(new Date(x).getUTCFullYear()), (y) => {
      const m = Math.pow(10, y); return (m >= 1 ? m.toFixed(0) : m.toFixed(1)) + "×";
    });
    const zb0 = ch.yS(Math.log10(1.05)), zb1 = ch.yS(Math.log10(0.95));
    ch.g.appendChild(svgEl("rect", { x: ch.p.l, y: zb0, width: ch.iw, height: zb1 - zb0, fill: GREEN, opacity: 0.12 }));
    ch.g.appendChild(svgEl("line", { x1: ch.p.l, y1: ch.yS(Math.log10(1)), x2: ch.p.l + ch.iw, y2: ch.yS(Math.log10(1)), stroke: GREEN, "stroke-width": 1.2, "stroke-dasharray": "5 4" }));
    const pts = usable.map((r) => [ch.xS(parseISO(r.date)), ch.yS(Math.log10(Math.max(r.close / r.wma, 0.4)))]);
    const line = svgEl("path", { d: pathFrom(pts), fill: "none", stroke: "#e9eef6", "stroke-width": 1.8 });
    ch.g.appendChild(line);
    const wmaMarks = [];
    (data.tops || []).forEach((tp) => wmaMarks.push([tp.date, GREEN]));
    (data.lows || []).forEach((lo) => wmaMarks.push([lo.date, RED]));
    wmaMarks.forEach(([date, color]) => {
      const row = usable.reduce((best, r) => Math.abs(parseISO(r.date) - parseISO(date)) < Math.abs(parseISO(best.date) - parseISO(date)) ? r : best, usable[0]);
      ch.g.appendChild(svgEl("circle", { cx: ch.xS(parseISO(row.date)), cy: ch.yS(Math.log10(row.close / row.wma)), r: 4.5, fill: color, stroke: "#080c14", "stroke-width": 1.2 }));
    });
    const px = priceNow();
    ch.g.appendChild(svgEl("circle", { cx: ch.xS(parseISO(todayISO())), cy: ch.yS(Math.log10(px / wma)), r: 6, fill: GOLD, stroke: "#111", "stroke-width": 1.5, id: "wma-today" }));
    const tip = $("wma-tip");
    const overlay = svgEl("rect", { x: ch.p.l, y: ch.p.t, width: ch.iw, height: ch.ih, fill: "transparent" });
    ch.g.appendChild(overlay);
    overlay.addEventListener("mousemove", (ev) => {
      const rect = svg.getBoundingClientRect();
      const xPx = (ev.clientX - rect.left) * (960 / rect.width);
      const t = (xPx - ch.p.l) / ch.iw * (x1 - x0) + x0;
      const row = usable.reduce((best, r) => Math.abs(parseISO(r.date) - t) < Math.abs(parseISO(best.date) - t) ? r : best, usable[0]);
      tip.hidden = false;
      tip.style.left = (ev.clientX - $("wma-wrap").getBoundingClientRect().left) + "px";
      tip.style.top = (ev.clientY - $("wma-wrap").getBoundingClientRect().top) + "px";
      tip.innerHTML = `<strong>${row.date}</strong><br>${(row.close / row.wma).toFixed(2)}×  ·  close ${fmtUSD(row.close)} / 200w ${fmtUSD(row.wma)}`;
    });
    overlay.addEventListener("mouseleave", () => { tip.hidden = true; });
    if (animate) animateStroke(line, 1800, 80);
  }

  function drawOscillator(kind, animate) {
    const series = state.data[kind];
    const svg = $(kind);
    if (!series || !series.dates.length) return;
    const xs = series.dates.map(parseISO);
    const ys = series.values;
    const x0 = xs[0], x1 = xs[xs.length - 1];
    const log = kind === "puell";
    const ymin = log ? Math.log10(0.2) : 0;
    const ymax = log ? Math.log10(12) : 6;
    const yVal = (v) => log ? Math.log10(Math.max(v, 0.15)) : v;
    const ch = makeChart(svg, { w: 960, h: 440, x0, x1, y0: ymin, y1: ymax, pad: { l: 54, r: 16, t: 18, b: 42 } });
    const years = [];
    for (let y = 2012; y <= 2026; y += 2) years.push(Date.UTC(y, 0, 1));
    const yTicks = log ? [0.25, 0.5, 1, 2, 4, 8].map(Math.log10) : [0, 1, 2, 3, 4, 5];
    drawAxes(ch, years, yTicks, (x) => String(new Date(x).getUTCFullYear()), (y) => {
      const v = log ? Math.pow(10, y) : y;
      return v >= 1 ? v.toFixed(0) : v.toFixed(1);
    });
    if (kind === "mvrv") {
      ch.g.appendChild(svgEl("rect", { x: ch.p.l, y: ch.yS(0.8), width: ch.iw, height: ch.yS(0) - ch.yS(0.8), fill: GREEN, opacity: 0.08 }));
      ch.g.appendChild(svgEl("line", { x1: ch.p.l, y1: ch.yS(1), x2: ch.p.l + ch.iw, y2: ch.yS(1), stroke: GREEN, "stroke-width": 1.2, "stroke-dasharray": "5 4" }));
    } else {
      ch.g.appendChild(svgEl("rect", { x: ch.p.l, y: ch.yS(yVal(0.5)), width: ch.iw, height: ch.yS(yVal(0.2)) - ch.yS(yVal(0.5)), fill: GREEN, opacity: 0.08 }));
    }
    const pts = xs.map((x, i) => [ch.xS(x), ch.yS(yVal(ys[i]))]);
    const line = svgEl("path", { d: pathFrom(pts), fill: "none", stroke: kind === "mvrv" ? "#6ea8fe" : "#f0c14b", "stroke-width": 1.7 });
    ch.g.appendChild(line);
    (series.at.tops || []).forEach((m) => {
      if (m.value == null) return;
      ch.g.appendChild(svgEl("circle", { cx: ch.xS(parseISO(m.date)), cy: ch.yS(yVal(m.value)), r: 4.5, fill: GREEN, stroke: "#080c14", "stroke-width": 1.2 }));
    });
    (series.at.lows || []).forEach((m) => {
      if (m.value == null) return;
      ch.g.appendChild(svgEl("circle", { cx: ch.xS(parseISO(m.date)), cy: ch.yS(yVal(m.value)), r: 4.5, fill: RED, stroke: "#080c14", "stroke-width": 1.2 }));
    });
    const lastX = xs[xs.length - 1], lastY = ys[ys.length - 1];
    ch.g.appendChild(svgEl("circle", { cx: ch.xS(lastX), cy: ch.yS(yVal(lastY)), r: 6, fill: GOLD, stroke: "#111", "stroke-width": 1.5, id: kind + "-today" }));
    $(kind + "-legend").innerHTML = `<span><i style="background:${kind === "mvrv" ? "#6ea8fe" : "#f0c14b"}"></i>${kind === "mvrv" ? "MVRV" : "Puell"} · last ${series.lastDate} · ${lastY.toFixed(2)}</span><span><i style="background:${GREEN}"></i>cycle tops</span><span><i style="background:${RED}"></i>cycle lows</span>`;
    const tip = $(kind + "-tip");
    const overlay = svgEl("rect", { x: ch.p.l, y: ch.p.t, width: ch.iw, height: ch.ih, fill: "transparent" });
    ch.g.appendChild(overlay);
    overlay.addEventListener("mousemove", (ev) => {
      const rect = svg.getBoundingClientRect();
      const xPx = (ev.clientX - rect.left) * (960 / rect.width);
      const t = (xPx - ch.p.l) / ch.iw * (x1 - x0) + x0;
      let best = 0, bestD = Infinity;
      xs.forEach((x, i) => { const d = Math.abs(x - t); if (d < bestD) { bestD = d; best = i; } });
      tip.hidden = false;
      tip.style.left = (ev.clientX - $(kind + "-wrap").getBoundingClientRect().left) + "px";
      tip.style.top = (ev.clientY - $(kind + "-wrap").getBoundingClientRect().top) + "px";
      tip.innerHTML = `<strong>${series.dates[best]}</strong><br>${ys[best].toFixed(3)}`;
    });
    overlay.addEventListener("mouseleave", () => { tip.hidden = true; });
    if (animate) animateStroke(line, 1800, 60);
  }

  function refreshCandidateLow() {
    const data = state.data;
    if (!data || !data.lows || !data.tops) return false;
    const cand = data.lows[data.lows.length - 1];
    const top = data.tops[data.tops.length - 1];
    if (!cand || !top || cand.confirmed !== false) return false;
    let bestDate = cand.date, bestPx = cand.price;
    const consider = (date, lo) => {
      if (!date || lo == null || !isFinite(lo) || date < top.date) return;
      if (lo < bestPx - 1e-8 || (Math.abs(lo - bestPx) < 1e-8 && date < bestDate)) {
        bestPx = lo;
        bestDate = date;
      }
    };
    const era = (data.halving_paths || []).find((h) => h.era === "2024");
    (era && era.path ? era.path : []).forEach((p) => consider(p.date, p.l));
    const dd = (data.top_dd_paths || []).find((row) => row.cycle === top.cycle);
    (dd && dd.path ? dd.path : []).forEach((p) => {
      const lo = p.l != null ? p.l : (p.dd_low != null ? top.price * (1 + p.dd_low / 100) : null);
      consider(p.date, lo);
    });
    if (Math.abs(bestPx - cand.price) < 1e-8 && bestDate === cand.date) return false;
    cand.date = bestDate;
    cand.price = bestPx;
    cand.src = "coinbase";
    cand.note = "candidate / unconfirmed; lowest Coinbase daily wick since the 2025-10-06 top";
    if (data.today) data.today.days_since_2026_candidate_low = daysBetween(bestDate, todayISO());
    const pat = data.patterns || {};
    const last = (arr) => (arr && arr.length ? arr[arr.length - 1] : null);
    const l2l = last(pat.low_to_low);
    if (l2l) {
      l2l.to = bestDate;
      l2l.days = daysBetween(l2l.from || data.lows[data.lows.length - 2].date, bestDate);
      l2l.confirmed = false;
    }
    const t2l = last(pat.top_to_low);
    if (t2l) {
      if (t2l.to !== undefined) t2l.to = bestDate;
      if (t2l.low !== undefined) t2l.low = bestDate;
      t2l.days = daysBetween(t2l.from || t2l.top || top.date, bestDate);
      if (t2l.low_price !== undefined) t2l.low_price = bestPx;
    }
    const h2l = last(pat.halving_to_low);
    if (h2l) {
      h2l.low = bestDate;
      h2l.days = daysBetween(h2l.halving || data.halvings[data.halvings.length - 1].date, bestDate);
      h2l.low_price = bestPx;
    }
    const ddRow = last(pat.drawdowns);
    if (ddRow) {
      ddRow.low = bestDate;
      ddRow.low_px = bestPx;
      ddRow.drawdown_pct = (bestPx / (ddRow.top_px || top.price) - 1) * 100;
    }
    if (data.blocks && data.blocks.lows && data.blocks.lows.length) {
      const blow = data.blocks.lows[data.blocks.lows.length - 1];
      blow.date = bestDate;
      if (bestDate === todayISO() && state.blockHeight) blow.height = state.blockHeight;
      const ring = data.blocks.clock && data.blocks.clock.rings && data.blocks.clock.rings[2];
      if (ring && blow.height) ring.end = blow.height - ring.lowHeight;
      const biv = data.blocks.intervals;
      if (biv) {
        const bL2L = last(biv.low_to_low);
        if (bL2L && blow.height) {
          bL2L.to = bestDate;
          bL2L.days = daysBetween(bL2L.from || data.lows[data.lows.length - 2].date, bestDate);
          bL2L.blocks = blow.height - data.blocks.lows[data.blocks.lows.length - 2].height;
          bL2L.confirmed = false;
        }
        const bT2L = last(biv.top_to_low);
        if (bT2L && blow.height) {
          bT2L.to = bestDate;
          bT2L.days = daysBetween(top.date, bestDate);
          bT2L.blocks = blow.height - data.blocks.tops[data.blocks.tops.length - 1].height;
          bT2L.confirmed = false;
        }
      }
    }
    return true;
  }

  /* ---------- four-year cycle rows (weekly candles) ---------- */
  const PHASES = [
    { name: "Bear", color: "#ff7a8a", band: "rgba(255, 91, 110, 0.11)" },
    { name: "Pre-Bull", color: "#6ea8fe", band: "rgba(110, 168, 254, 0.11)" },
    { name: "1st Bull", color: "#2dd4bf", band: "rgba(45, 212, 191, 0.11)" },
    { name: "2nd Bull", color: "#86e07a", band: "rgba(134, 224, 122, 0.11)" },
  ];
  const cyc = { data: null, tail: new Map(), lay: null, pinned: false, lastDraw: 0, width: 0 };

  function utcTodayISO() { return isoFromUTC(Date.now()); }
  function addDaysISO(iso, n) { return isoFromUTC(parseISO(iso) + n * 86400000); }
  function mondayISO(iso) {
    const dow = (new Date(parseISO(iso)).getUTCDay() + 6) % 7; // Mon=0
    return addDaysISO(iso, -dow);
  }
  function dayFrac(iso) { // fraction of the calendar year elapsed at this date
    const [y] = iso.split("-").map(Number);
    const a = Date.UTC(y, 0, 1), b = Date.UTC(y + 1, 0, 1);
    return { y, f: (parseISO(iso) - a) / (b - a) };
  }
  function fmtK(n) { return n >= 1000 ? "$" + (n / 1000).toFixed(n >= 100000 ? 1 : 1).replace(/\.0$/, "") + "k" : "$" + Math.round(n); }
  function fmtPrice(n) { return n >= 1000 ? "$" + Math.round(n).toLocaleString("en-US") : "$" + n.toFixed(n < 100 ? 2 : 1).replace(/\.0$/, ""); }

  function rebuildCycleTail() {
    const d = cyc.data;
    if (!d || !d.rows.length) return;
    const row = d.rows[d.rows.length - 1];
    const days = [...cyc.tail.values()].sort((a, b) => a[0].localeCompare(b[0]));
    const weeks = new Map();
    days.forEach(([date, o, h, l, c]) => {
      const m = mondayISO(date);
      const w = weeks.get(m);
      if (!w) weeks.set(m, [m, o, h, l, c]);
      else { w[2] = Math.max(w[2], h); w[3] = Math.min(w[3], l); w[4] = c; }
    });
    [...weeks.values()].forEach((w) => {
      const i = row.weeks.findIndex((x) => x[0] === w[0]);
      if (i >= 0) row.weeks[i] = w; else if (w[0] > row.weeks[row.weeks.length - 1][0]) row.weeks.push(w);
    });
    row.weeks.sort((a, b) => a[0].localeCompare(b[0]));
    cyc.lastDaily = days.length ? days[days.length - 1][0] : d.meta.lastDaily;
    cyc.liveOverlay = null;
  }

  function currentWeekWithLive() {
    // returns the rows with the live ticker folded into the newest weekly candle (copy of that candle only)
    const d = cyc.data;
    const row = d.rows[d.rows.length - 1];
    const last = row.weeks[row.weeks.length - 1];
    const px = state.livePrice;
    if (px && mondayISO(utcTodayISO()) === last[0]) {
      const w = last.slice();
      w[4] = px; w[2] = Math.max(w[2], px); w[3] = Math.min(w[3], px);
      return { row, weeks: row.weeks.slice(0, -1).concat([w]) };
    }
    return { row, weeks: row.weeks };
  }

  function drawCycles() {
    const d = cyc.data;
    const svg = $("cycles");
    if (!d || !svg) return;
    const scroll = $("cycles-scroll");
    const W = Math.max(Math.floor(scroll.clientWidth) || 720, 720);
    cyc.width = W;
    const narrow = W < 900;
    const padL = 10, padR = 10, headTop = 6;
    const rowH = narrow ? 140 : 156;
    const footH = 62;
    const nRows = d.rows.length;
    const H = headTop + nRows * rowH + footH;
    const colW = (W - padL - padR) / 4;
    const fy = headTop + nRows * rowH;
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    $("cycles-inner").style.width = W + "px";
    [...svg.querySelectorAll(":scope > :not(title):not(desc)")].forEach((n) => n.remove());
    const live = currentWeekWithLive();
    const FONT = "Instrument Sans, sans-serif", MONO = "IBM Plex Mono, ui-monospace, monospace";
    const halo = "paint-order: stroke; stroke: #0b1019; stroke-width: 3px; stroke-linejoin: round;";
    const text = (x, y, str, o) => {
      const t = svgEl("text", Object.assign({ x, y, "font-family": FONT, "font-size": 11.5 }, o || {}));
      if (!(o && o.nohalo)) t.setAttribute("style", halo);
      t.textContent = str;
      svg.appendChild(t);
      return t;
    };
    // phase bands
    PHASES.forEach((p, i) => {
      svg.appendChild(svgEl("rect", { x: padL + i * colW, y: headTop, width: colW, height: fy - headTop, fill: p.band }));
    });
    for (let i = 1; i < 4; i++) svg.appendChild(svgEl("line", { x1: padL + i * colW, x2: padL + i * colW, y1: headTop, y2: fy, stroke: "#223044", "stroke-width": 1, "stroke-dasharray": "2 4" }));
    for (let r = 1; r < nRows; r++) svg.appendChild(svgEl("line", { x1: padL, x2: W - padR, y1: headTop + r * rowH, y2: headTop + r * rowH, stroke: "#223044", "stroke-width": 1 }));

    const lay = { rows: [], W, H, padL, colW, rowH, headTop };
    const plotTopOff = 38, plotBotOff = 24;
    const cw = Math.max(1.6, Math.min(5, (colW / 52) * 0.68));
    d.rows.forEach((row, ri) => {
      const rowTop = headTop + ri * rowH;
      const pTop = rowTop + plotTopOff, pBot = rowTop + rowH - plotBotOff;
      const weeks = ri === nRows - 1 ? live.weeks : row.weeks;
      let hi = -Infinity, lo = Infinity;
      weeks.forEach((w) => { hi = Math.max(hi, w[2]); lo = Math.min(lo, w[3]); });
      const lh = Math.log(hi), ll = Math.log(lo);
      const yOf = (p) => pTop + ((lh - Math.log(p)) / (lh - ll || 1)) * (pBot - pTop);
      const xOf = (mon) => {
        const { y, f } = dayFrac(addDaysISO(mon, 3));
        return padL + (y - row.start + f) * colW;
      };
      // year labels
      for (let c = 0; c < 4; c++) {
        const yr = row.start + c;
        const future = Date.UTC(yr, 0, 1) > Date.now();
        text(padL + c * colW + 9, rowTop + 22, String(yr), { fill: PHASES[c].color, "font-size": 15, "font-weight": 700, "font-family": MONO, opacity: future ? 0.6 : 1, nohalo: true });
      }
      const pts = [];
      const g = svgEl("g", {});
      weeks.forEach((w, wi) => {
        const x = xOf(w[0]);
        const up = w[4] >= w[1];
        const col = up ? GREEN : RED;
        const yh = yOf(w[2]), yl = yOf(w[3]), yo = yOf(w[1]), yc = yOf(w[4]);
        g.appendChild(svgEl("line", { x1: x, x2: x, y1: yh, y2: yl, stroke: col, "stroke-width": 1 }));
        const top = Math.min(yo, yc), bh = Math.max(1, Math.abs(yo - yc));
        g.appendChild(svgEl("rect", { x: x - cw / 2, y: top, width: cw, height: bh, fill: col }));
        pts.push({ x, w, wi });
      });
      svg.appendChild(g);
      const info = { ri, row, rowTop, pts, yOf, weeks };
      lay.rows.push(info);

      const lastRow = ri === nRows - 1;
      // top / low labels
      const hiW = weeks.reduce((a, w) => (w[2] > a[2] ? w : a), weeks[0]);
      const loW = weeks.reduce((a, w) => (w[3] < a[3] ? w : a), weeks[0]);
      const clampX = (x, str, size = 11.5) => {
        const half = (str.length * 6.3 * (size / 11.5)) / 2 + 2;
        return Math.max(padL + half, Math.min(W - padR - half, x));
      };
      if (!lastRow) {
        const s1 = "Top " + fmtPrice(row.high.price);
        const hx = xOf(hiW[0]);
        text(clampX(hx, s1), yOf(hiW[2]) - 6, s1, { fill: "#f0c14b", "text-anchor": "middle", "font-weight": 600 });
        svg.appendChild(svgEl("circle", { cx: hx, cy: yOf(hiW[2]), r: 2.4, fill: "#f0c14b" }));
      }
      const s2 = (lastRow ? "Low " : "Low ") + fmtPrice(row.low.price);
      const lx = xOf(loW[0]);
      const lowAnchor = lastRow ? "end" : "middle";
      text(lastRow ? lx - 4 : clampX(lx, s2), yOf(loW[3]) + 13, s2, { fill: "#ff9aa6", "text-anchor": lowAnchor, "font-weight": 600 });
      svg.appendChild(svgEl("circle", { cx: lx, cy: yOf(loW[3]), r: 2.4, fill: "#ff9aa6" }));

      if (lastRow) {
        const lw = weeks[weeks.length - 1];
        const nx = xOf(lw[0]), ny = yOf(lw[4]);
        const ring = svgEl("circle", { cx: nx, cy: ny, r: 8, fill: "none", stroke: "#f7931a", "stroke-width": 1.5, opacity: 0.55 });
        svg.appendChild(ring);
        svg.appendChild(svgEl("circle", { cx: nx, cy: ny, r: 3.6, fill: "#f7931a", stroke: "#0b1019", "stroke-width": 1.2 }));
        text(nx + 13, ny - 5, "NOW", { fill: "#f7931a", "font-weight": 700, "font-size": 11.5 });
        text(nx + 13, ny + 11, fmtPrice(lw[4]), { fill: "#f7931a", "font-weight": 600, "font-size": 12 });
        // prior-cycle top reference in the empty 2028–29 space
        const cx = padL + 3 * colW;
        text(cx, rowTop + rowH / 2 - 4, "Prior cycle top", { fill: "#8b97a8", "text-anchor": "middle", "font-size": 12, nohalo: true });
        text(cx, rowTop + rowH / 2 + 14, fmtPrice(row.priorTop.price) + " · " + fmtMDY(row.priorTop.date), { fill: "#c3ccda", "text-anchor": "middle", "font-size": 12.5, "font-weight": 600, nohalo: true });
      }
    });
    // stepped footer
    const step = 8, base = fy + 24;
    let pathD = "";
    PHASES.forEach((p, i) => {
      const y = base - i * step;
      const x0 = padL + i * colW, x1 = x0 + colW;
      pathD += (i === 0 ? `M ${x0} ${y}` : ` L ${x0} ${y}`) + ` L ${x1} ${y}`;
    });
    svg.appendChild(svgEl("path", { d: pathD, fill: "none", stroke: "#2b3a52", "stroke-width": 5, "stroke-linejoin": "miter" }));
    PHASES.forEach((p, i) => {
      const y = base - i * step;
      svg.appendChild(svgEl("line", { x1: padL + i * colW + 1, x2: padL + (i + 1) * colW - 1, y1: y, y2: y, stroke: p.color, "stroke-width": 2, opacity: 0.9 }));
      text(padL + i * colW + colW / 2, base + 22, p.name, { fill: p.color, "text-anchor": "middle", "font-size": 14, "font-weight": 700, nohalo: true });
    });
    // selection guide (above everything, below overlay)
    const guide = svgEl("line", { id: "cycles-guide", y1: 0, y2: 0, x1: 0, x2: 0, stroke: "#e9eef6", "stroke-width": 1, opacity: 0.6, visibility: "hidden", "pointer-events": "none" });
    svg.appendChild(guide);
    cyc.lay = lay;
    const lastW = live.weeks[live.weeks.length - 1];
    const partial = mondayISO(cyc.lastDaily || d.meta.lastDaily) === lastW[0] && addDaysISO(lastW[0], 6) > (cyc.lastDaily || d.meta.lastDaily);
    lay.partialMon = partial ? lastW[0] : null;
    $("cycles-meta").textContent = `Weekly candles, Monday start (UTC), through ${fmtMDY(cyc.lastDaily || d.meta.lastDaily)}${partial ? " (current week still forming)" : ""}. ${d.meta.source}.` + (W > scroll.clientWidth + 2 ? " Scroll sideways to see the full chart." : "");
    cyc.lastDraw = Date.now();
  }

  function cyclesPick(ev) {
    const lay = cyc.lay;
    if (!lay) return null;
    const rect = $("cycles").getBoundingClientRect();
    const px = ev.clientX - rect.left, py = ev.clientY - rect.top;
    const ri = Math.floor((py - lay.headTop) / lay.rowH);
    if (ri < 0 || ri >= lay.rows.length) return null;
    const info = lay.rows[ri];
    let best = null, bd = Infinity;
    info.pts.forEach((p) => { const dd = Math.abs(p.x - px); if (dd < bd) { bd = dd; best = p; } });
    const tol = Math.max(6, lay.colW / 52 * 1.6);
    if (!best || bd > tol) return null;
    return { info, pt: best, px, py };
  }

  function showCycleTip(hit) {
    const tip = $("cycles-tip"), guide = $("cycles-guide");
    if (!hit) { tip.hidden = true; if (guide) guide.setAttribute("visibility", "hidden"); cyc.pinned = false; return; }
    const { info, pt } = hit;
    const [mon, o, h, l, c] = pt.w;
    const ref = info.row.priorTop;
    const pc = (v) => fmtPct((v / ref.price - 1) * 100);
    const partial = cyc.lay.partialMon === mon;
    const isoEnd = addDaysISO(mon, 6);
    const yr = new Date(parseISO(addDaysISO(mon, 3))).getUTCFullYear();
    const phase = PHASES[yr - info.row.start] ? PHASES[yr - info.row.start].name : "";
    tip.innerHTML =
      `<strong>Week of ${fmtMDY(mon)}</strong>${partial ? " <span style=\"color:#8b97a8\">(so far)</span>" : ""}<br>` +
      `<span style="color:#8b97a8">${yr} · ${phase}</span><br>` +
      `<span class="mono">O ${fmtUSD(o)} &nbsp; H ${fmtUSD(h)}<br>L ${fmtUSD(l)} &nbsp; C ${fmtUSD(c)}</span><br>` +
      `<span style="color:#8b97a8">vs prior top ${fmtUSD(ref.price)} (${fmtMDY(ref.date)})</span><br>` +
      `Close <strong style="color:${c < ref.price ? RED : GREEN}">${pc(c)}</strong> · Low ${pc(l)}`;
    tip.hidden = false;
    const scroll = $("cycles-scroll");
    const tw = tip.offsetWidth;
    const visRight = scroll.scrollLeft + scroll.clientWidth;
    const flip = pt.x + 12 + tw > Math.min(cyc.width, visRight);
    tip.classList.toggle("flip", flip);
    tip.style.left = pt.x + "px";
    const ty = Math.max(6, Math.min(cyc.lay.H - tip.offsetHeight - 6, info.rowTop + 30));
    tip.style.top = ty + "px";
    if (guide) {
      guide.setAttribute("x1", pt.x); guide.setAttribute("x2", pt.x);
      guide.setAttribute("y1", info.rowTop + 4); guide.setAttribute("y2", info.rowTop + cyc.lay.rowH - 4);
      guide.setAttribute("visibility", "visible");
    }
  }

  function setupCycles() {
    const svg = $("cycles");
    svg.addEventListener("pointermove", (ev) => {
      if (ev.pointerType !== "mouse") return;
      showCycleTip(cyclesPick(ev));
      cyc.pinned = !$("cycles-tip").hidden;
    });
    svg.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") showCycleTip(null); });
    svg.addEventListener("click", (ev) => {
      const hit = cyclesPick(ev);
      showCycleTip(hit);
      cyc.pinned = !!hit;
    });
    let rt = null;
    window.addEventListener("resize", () => {
      clearTimeout(rt);
      rt = setTimeout(() => { if (Math.max($("cycles-scroll").clientWidth, 720) !== cyc.width && !cyc.pinned) drawCycles(); }, 150);
    });
  }

  async function fetchCycleTail() {
    const d = cyc.data;
    if (!d) return;
    const seamNext = addDaysISO(d.meta.seam, 1);
    const start = d.meta.tailStart > seamNext ? d.meta.tailStart : seamNext;
    const url = `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400&start=${start}T00:00:00Z&end=${new Date().toISOString()}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error("cycle tail HTTP " + res.status);
    const rows = await res.json();
    const today = utcTodayISO();
    let n = 0;
    rows.forEach((r) => {
      const date = isoFromUTC(r[0] * 1000);
      if (date > today || date < start) return;
      cyc.tail.set(date, [date, +r[3], +r[2], +r[1], +r[4]]);
      n++;
    });
    if (n) rebuildCycleTail();
    return n;
  }

  async function loadCycles() {
    const res = await fetch("cycles.json");
    if (!res.ok) throw new Error("cycles.json HTTP " + res.status);
    cyc.data = await res.json();
    cyc.data.dailyTail.forEach((r) => cyc.tail.set(r[0], r));
    cyc.lastDaily = cyc.data.meta.lastDaily;
    rebuildCycleTail();
    setupCycles();
    drawCycles();
    const refresh = () => fetchCycleTail().then((n) => { if (n && !cyc.pinned) drawCycles(); }).catch((e) => console.warn("cycles", e));
    refresh();
    setInterval(refresh, 15 * 60 * 1000);
  }

  function liveCycles() {
    // fold the live ticker into the newest weekly candle, at most every 5 s and never while a tooltip is open
    if (!cyc.data || !cyc.lay || cyc.pinned || Date.now() - cyc.lastDraw < 5000) return;
    drawCycles();
  }

  function drawAll(animate) {
    drawClock(animate);
    drawHalving(animate);
    drawDrawdown(animate);
    drawWMA(animate);
    drawOscillator("mvrv", animate);
    drawOscillator("puell", animate);
    if (cyc.data) drawCycles();
  }

  /* ---------- live markers (cheap) ---------- */
  function updateLiveMarks() {
    if (!state.data || priceNow() == null) return;
    liveCycles();
    const now = Date.now();
    if (now - state.lastMarkerAt < 400) return;
    state.lastMarkerAt = now;
    const px = priceNow();
    const day = daysBetween("2025-10-06", todayISO());
    const dd = (px / TOP_PX - 1) * 100;
    const ddEl = $("dd-today");
    if (ddEl) {
      const p = { l: 58, t: 18, r: 16, b: 42 };
      const ih = 440 - p.t - p.b, iw = 960 - p.l - p.r;
      ddEl.setAttribute("cx", p.l + (Math.min(day, 450) / 450) * iw);
      ddEl.setAttribute("cy", p.t + ((5 - dd) / 100) * ih);
    }
    const { wma } = currentWMA();
    const wmaEl = $("wma-today");
    if (wmaEl && state.data.weeklyCloses.length) {
      const rows = state.data.weeklyCloses;
      const x0 = parseISO(rows[0].date), x1 = parseISO(weekEndISO(todayISO()));
      const p = { l: 54, t: 18, r: 16, b: 42 };
      const iw = 960 - p.l - p.r, ih = 440 - p.t - p.b;
      const y0 = Math.log10(0.45), y1 = Math.log10(18);
      const mult = px / wma;
      wmaEl.setAttribute("cx", p.l + ((parseISO(todayISO()) - x0) / (x1 - x0)) * iw);
      wmaEl.setAttribute("cy", p.t + ((y1 - Math.log10(mult)) / (y1 - y0)) * ih);
    }
    const hv = $("halving-today");
    if (hv) {
      const era = state.data.halving_paths.find((h) => h.era === "2024");
      if (era && era.path.length) {
        const base = era.base || (era.path.find((pt) => pt.d === 0) || era.path[0]).c;
        const useBlocks = state.mode === "blocks";
        const x = useBlocks && state.blockHeight ? state.blockHeight - 840000 : daysBetween(era.halving, todayISO());
        const x0 = useBlocks ? 0 : -600, x1 = useBlocks ? 140000 : 1460;
        const p = { l: 72, t: 28, r: 18, b: 46 };
        const iw = 960 - p.l - p.r, ih = 460 - p.t - p.b;
        const y0 = Math.log10(useBlocks ? 0.35 : 0.15), y1 = Math.log10(useBlocks ? 120 : 50);
        const mult = px / base;
        hv.setAttribute("cx", p.l + ((Math.min(Math.max(x, x0), x1) - x0) / (x1 - x0)) * iw);
        hv.setAttribute("cy", p.t + ((y1 - Math.log10(Math.max(mult, 0.15))) / (y1 - y0)) * ih);
      }
    }
  }

  /* ---------- ingest new daily candles ---------- */
  function dataEnds() {
    return state.data.meta.dailyEnds || state.data.today.date;
  }

  function upsert(path, rec) {
    const i = path.findIndex((p) => p.date === rec.date);
    if (i >= 0) { Object.assign(path[i], rec); return 0; }
    if (!path.length || rec.date > path[path.length - 1].date) { path.push(rec); return 1; }
    let j = path.findIndex((p) => p.date > rec.date);
    if (j < 0) j = path.length;
    path.splice(j, 0, rec);
    return 1;
  }

  function applyCandle(c) {
    const data = state.data;
    let added = 0;
    const h2024 = data.halving_paths.find((h) => h.era === "2024");
    if (h2024) {
      const last = h2024.path[h2024.path.length - 1];
      const rec = {
        d: daysBetween(h2024.halving, c.date),
        date: c.date, h: c.h, l: c.l, c: c.c,
        b: last && last.b != null ? last.b + Math.round(Math.max(0, daysBetween(last.date, c.date)) * 144.5) : null,
      };
      if (c.date === todayISO() && state.blockHeight) rec.b = state.blockHeight - 840000;
      added += upsert(h2024.path, rec);
    }
    const dd = data.top_dd_paths.find((t) => t.cycle === "2025");
    if (dd) {
      added += upsert(dd.path, {
        d: daysBetween(dd.top, c.date), date: c.date, c: c.c,
        dd_low: (c.l / TOP_PX - 1) * 100,
        dd_close: (c.c / TOP_PX - 1) * 100,
      }) ? 0 : 0;
      upsert(dd.path, {
        d: daysBetween(dd.top, c.date), date: c.date, c: c.c,
        dd_low: (c.l / TOP_PX - 1) * 100,
        dd_close: (c.c / TOP_PX - 1) * 100,
      });
    }
    const we = weekEndISO(c.date);
    const weeks = data.weeklyCloses;
    const w = weeks.find((x) => x.date === we);
    if (w) w.close = c.c;
    else if (!weeks.length || we > weeks[weeks.length - 1].date) weeks.push({ date: we, close: c.c });
    if (c.date > data.meta.dailyEnds) data.meta.dailyEnds = c.date;
    state.candleLast = c.date;
    return added;
  }

  async function fetchNewCandles() {
    const start = dataEnds();
    const url = `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400&start=${start}T00:00:00Z&end=${new Date().toISOString()}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error("candles HTTP " + res.status);
    const rows = await res.json();
    const candles = rows.map((r) => ({
      date: isoFromUTC(r[0] * 1000), l: +r[1], h: +r[2], o: +r[3], c: +r[4],
    })).sort((a, b) => a.date.localeCompare(b.date));
    let added = 0;
    candles.forEach((c) => { added += applyCandle(c); });
    state.candlesAdded += added;
    if (candles.length) state.candleLast = candles[candles.length - 1].date;
    const candChanged = refreshCandidateLow();
    return { added, n: candles.length, last: state.candleLast, candChanged };
  }

  async function fetchMVRV() {
    const last = state.data.mvrv.lastDate;
    let url = `https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=CapMVRVCur&frequency=1d&start_time=${last}&page_size=100`;
    let newest = last;
    while (url) {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) break;
      const page = await res.json();
      (page.data || []).forEach((rec) => {
        if (!rec.CapMVRVCur) return;
        const d = rec.time.slice(0, 10);
        const v = +rec.CapMVRVCur;
        const i = state.data.mvrv.dates.indexOf(d);
        if (i >= 0) state.data.mvrv.values[i] = v;
        else if (d > last) {
          state.data.mvrv.dates.push(d);
          state.data.mvrv.values.push(v);
        }
        if (d > newest) newest = d;
      });
      url = page.next_page_url || null;
    }
    state.data.mvrv.lastDate = newest;
    state.mvrvLast = newest;
  }

  async function fetchHeight() {
    const res = await fetch("https://mempool.space/api/blocks/tip/height", { cache: "no-store" });
    if (!res.ok) throw new Error("height HTTP " + res.status);
    const n = parseInt(await res.text(), 10);
    if (!n) throw new Error("bad height");
    state.blockHeight = n;
    state.blockTime = new Date();
    const next = state.data.blocks.nextHalving;
    const left = next - n;
    $("live-height").textContent = fmtInt(n);
    $("block-meta").textContent = fmtInt(left) + " blocks to halving #" + 5 + "  ·  " + formatET(state.blockTime);
    $("block-card").classList.add("live");
  }

  /* ---------- price stream ---------- */
  function applyPrice(quote) {
    state.livePrice = quote.price;
    state.liveTime = quote.time;
    state.liveSource = quote.source;
    const ref = state.data && state.data.today ? state.data.today.bitstamp_close : null;
    $("live-price").textContent = fmtUSD(quote.price, 2);
    if (ref) {
      const chg = (quote.price / ref - 1) * 100;
      $("live-chg").textContent = fmtPct(chg, 2);
      $("live-chg").className = "chg " + (chg >= 0 ? "up" : "down");
    }
    $("live-meta").textContent = quote.source + " · " + formatET(quote.time, true);
    $("ticker").classList.add("live");
    $("ticker").classList.remove("err");
    updateLiveMarks();
    updateStatus();
  }

  async function fetchPriceREST() {
    let lastErr = null;
    for (const api of REST_APIS) {
      try {
        const res = await fetch(api.url, { cache: "no-store" });
        if (!res.ok) throw new Error(api.name + " HTTP " + res.status);
        const q = api.parse(await res.json());
        if (!q.price) throw new Error("bad payload");
        applyPrice({ price: q.price, time: q.time, source: api.name + " REST" });
        return;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("all REST tickers failed");
  }

  function connectWS() {
    let ws;
    try { ws = new WebSocket("wss://ws-feed.exchange.coinbase.com"); }
    catch (e) { return null; }
    let lastMsg = 0;
    ws.onopen = () => {
      state.wsOpen = true;
      ws.send(JSON.stringify({ type: "subscribe", product_ids: ["BTC-USD"], channels: ["ticker"] }));
      updateStatus();
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type === "ticker" && msg.price) {
        lastMsg = Date.now();
        applyPrice({ price: +msg.price, time: msg.time ? new Date(msg.time) : new Date(), source: "Coinbase WS" });
      }
    };
    ws.onclose = () => { state.wsOpen = false; updateStatus(); };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
    setInterval(() => {
      if (!state.wsOpen || (lastMsg && Date.now() - lastMsg > 45000)) {
        fetchPriceREST().catch(() => {});
      }
    }, 30000);
    return ws;
  }

  function updateStatus() {
    const bits = [];
    bits.push(state.wsOpen ? "Coinbase WS live" : (state.liveSource || "price via REST"));
    if (state.liveTime) bits.push("price " + formatET(state.liveTime, true));
    if (state.blockHeight) bits.push("tip " + fmtInt(state.blockHeight) + (state.blockTime ? " at " + formatET(state.blockTime) : ""));
    bits.push("candles through " + (state.candleLast || dataEnds()) + (state.candlesAdded ? ("  (+" + state.candlesAdded + " new days)") : ""));
    if (state.mvrvLast) bits.push("MVRV through " + state.mvrvLast);
    $("live-status").textContent = bits.join("  ·  ");
  }

  /* ---------- boot ---------- */
  function setMode(mode) {
    state.mode = mode;
    $("mode-days").classList.toggle("on", mode === "days");
    $("mode-blocks").classList.toggle("on", mode === "blocks");
    drawClock(true);
    drawHalving(true);
  }

  async function main() {
    const params = new URLSearchParams(location.search);
    const src = params.get("data") || "data.json";
    const res = await fetch(src);
    state.data = await res.json();
    if (!state.data.weeklyCloses && state.data.wma200_weekly) {
      state.data.weeklyCloses = state.data.wma200_weekly.map((w) => ({ date: w.date, close: w.close }));
    }
    $("gen-date").textContent = state.data.meta.generated;
    state.candleLast = dataEnds();
    state.mvrvLast = state.data.mvrv && state.data.mvrv.lastDate;
    if (params.get("mode") === "blocks") state.mode = "blocks";
    drawAll(true);
    loadCycles().catch((e) => { console.warn("cycles", e); const m = $("cycles-meta"); if (m) m.textContent = "Cycle rows unavailable (cycles.json failed to load)."; });
    $("mode-days").classList.toggle("on", state.mode === "days");
    $("mode-blocks").classList.toggle("on", state.mode === "blocks");
    $("mode-days").addEventListener("click", () => setMode("days"));
    $("mode-blocks").addEventListener("click", () => setMode("blocks"));

    connectWS();
    fetchPriceREST().catch((e) => {
      $("ticker").classList.add("err");
      $("live-meta").textContent = "live feed unavailable";
      console.warn(e);
    });
    fetchHeight().then(() => { if (state.mode === "blocks") drawClock(false); updateStatus(); }).catch((e) => {
      $("block-meta").textContent = "block height unavailable";
      console.warn(e);
    });
    fetchNewCandles().then((info) => {
      if (info.added > 0 || info.n > 0 || info.candChanged) drawAll(true);
      updateStatus();
    }).catch((e) => console.warn("candles", e));
    fetchMVRV().then(() => { drawOscillator("mvrv", false); updateStatus(); }).catch((e) => console.warn("mvrv", e));

    setInterval(() => { fetchNewCandles().then((info) => { if (info.added > 0 || info.candChanged) drawAll(false); updateStatus(); }).catch(() => {}); }, 15 * 60 * 1000);
    setInterval(() => { fetchHeight().then(() => { if (state.mode === "blocks") drawClock(false); updateStatus(); }).catch(() => {}); }, 60 * 1000);
    setInterval(() => { fetchMVRV().then(() => drawOscillator("mvrv", false)).catch(() => {}); }, 15 * 60 * 1000);
    setInterval(updateStatus, 15000);
  }

  main().catch((e) => {
    console.error(e);
    $("live-status").textContent = "failed to load data.json";
  });
})();
