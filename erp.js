/* EMR Tracker: ERP modules (Logistics, Supply chain, Electrical, Mechanical)
 * opened from a left icon rail.
 *
 * Read cost: nothing is loaded when the tracker opens. A module reads its
 * data only when it is opened, and each register is ONE document (master
 * lists) or one document per month (dated logs), so opening a module costs
 * about 2-3 document reads, not thousands.
 *
 * Storage: the database rules only allow writes to existing collections, so
 * (like Attendance and Manager Review) the data lives in tracker_syncMeta as
 * documents named erp__<module>__<register>[__YYYY-MM], each holding
 * { kind: "erp", rows: { <id>: {...} } }. Rows are written by field path, so
 * two people saving at once never overwrite each other.
 */
(function () {
  "use strict";

  var COLL = "tracker_syncMeta";
  var BRANCHES = ["Vikravandi", "Orathur"];

  // ---------- small helpers ----------
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function pad(n) { return String(n).padStart(2, "0"); }
  function todayISO() { var d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function thisMonth() { return todayISO().slice(0, 7); }
  function addDays(iso, n) {
    var p = iso.split("-"); var d = new Date(+p[0], +p[1] - 1, +p[2] + n);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }
  function daysUntil(iso) {
    if (!iso) return null;
    var p = iso.split("-"), t = todayISO().split("-");
    return Math.round((new Date(+p[0], +p[1] - 1, +p[2]) - new Date(+t[0], +t[1] - 1, +t[2])) / 86400000);
  }
  function fmtDate(d) { if (!d) return ""; var p = String(d).split("-"); return p.length === 3 ? p[2] + "-" + p[1] + "-" + p[0] : d; }
  function grp(n, dec) {
    n = Number(n) || 0; var neg = n < 0; n = Math.abs(n);
    var fixed = dec ? n.toFixed(dec) : String(Math.round(n));
    var parts = fixed.split("."), s = parts[0];
    var last3 = s.slice(-3), rest = s.slice(0, -3);
    if (rest) { rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ","); last3 = "," + last3; }
    var out = rest + last3 + (parts[1] && Number(parts[1]) ? "." + parts[1].replace(/0+$/, "") : "");
    return (neg ? "-" : "") + out;
  }
  function inr(n) { return (Number(n) < 0 ? "-" : "") + "₹" + grp(Math.abs(Number(n) || 0)); }
  function num(n) { return grp(n, 2); }
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function monthLabel(m) {
    var p = m.split("-"); var d = new Date(+p[0], +p[1] - 1, 1);
    return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  }

  // ---------- module definitions ----------
  function F(key, label, type, extra) { var f = { key: key, label: label, type: type || "text" }; for (var k in extra || {}) f[k] = extra[k]; return f; }

  function expiryFlags(row, fields) {
    var out = [];
    fields.forEach(function (f) {
      var d = daysUntil(row[f[0]]);
      if (d === null) return;
      if (d < 0) out.push({ cls: "bad", text: f[1] + " expired" });
      else if (d <= 30) out.push({ cls: "warn", text: f[1] + " in " + d + "d" });
    });
    return out;
  }

  function equipmentRegister(types) {
    return {
      key: "equipment", label: "Equipment", store: "single", labelOf: function (r) { return (r.tag || "") + (r.name ? " · " + r.name : ""); },
      sortBy: function (a, b) { return String(a.tag || "").localeCompare(String(b.tag || ""), undefined, { numeric: true }); },
      fields: [
        F("tag", "Tag / ID", "text", { required: true, placeholder: "e.g. GR-01" }),
        F("name", "Name", "text", { required: true, placeholder: "e.g. Granulator main drive" }),
        F("type", "Type", "select", { options: types }),
        F("location", "Branch", "select", { options: BRANCHES }),
        F("rating", "Rating (kW / HP / kVA)", "text"),
        F("make", "Make / model", "text", { list: false }),
        F("installed", "Installed on", "date", { list: false }),
        F("pmDays", "Service every (days)", "number"),
        F("lastService", "Last serviced", "date"),
        F("nextDue", "Next service due", "computed", { value: function (r) { return r.lastService && Number(r.pmDays) > 0 ? addDays(r.lastService, Number(r.pmDays)) : ""; }, fmt: "date" }),
        F("status", "Status", "select", { options: ["Running", "Standby", "Under repair", "Scrapped"], def: "Running" })
      ],
      flags: function (r) {
        var out = [];
        if (r.status === "Under repair") out.push({ cls: "bad", text: "Under repair" });
        if (r.status !== "Scrapped" && r.lastService && Number(r.pmDays) > 0) {
          var d = daysUntil(addDays(r.lastService, Number(r.pmDays)));
          if (d < 0) out.push({ cls: "bad", text: "Service overdue " + (-d) + "d" });
          else if (d <= 7) out.push({ cls: "warn", text: "Service in " + d + "d" });
        }
        return out;
      }
    };
  }

  function maintenanceRegister() {
    return {
      key: "maint", label: "Maintenance log", store: "monthly", dateField: "date",
      fields: [
        F("date", "Date", "date", { required: true, def: todayISO }),
        F("equipment", "Equipment", "ref", { ref: "equipment", required: true }),
        F("kind", "Type", "select", { options: ["Breakdown", "Preventive", "Inspection", "Overhaul"] }),
        F("problem", "Problem / work", "text"),
        F("action", "Action taken", "text"),
        F("downtime", "Downtime (hrs)", "number"),
        F("cost", "Cost", "money"),
        F("doneBy", "Done by", "text"),
        F("status", "Status", "select", { options: ["Done", "Open"], def: "Done" })
      ],
      flags: function (r) { return r.status === "Open" ? [{ cls: "bad", text: "Open" }] : []; },
      // A finished preventive service or overhaul moves the machine's
      // "Last serviced" date forward, so the service-due alert clears itself.
      hook: function (ctx) {
        var r = ctx.row;
        if (!r.equipmentId || r.status !== "Done" || (r.kind !== "Preventive" && r.kind !== "Overhaul")) return;
        var eq = ctx.master("equipment");
        var e = eq && eq.rows[r.equipmentId];
        if (!e || (e.lastService && e.lastService >= r.date)) return;
        ctx.update("equipment", r.equipmentId, "lastService", r.date);
      }
    };
  }

  var MOVE_SIGN = {
    "Receipt (In)": 1, "Job work receipt (In)": 1, "Return from production (In)": 1, "Adjustment +": 1,
    "Issue to production (Out)": -1, "Dispatch (Out)": -1, "Job work return (Out)": -1, "Adjustment −": -1
  };

  var MODULES = [
    {
      key: "logistics", label: "Logistics", color: "var(--blue)",
      icon: '<path d="M3 7h11v9H3z"/><path d="M14 10h4l3 3v3h-7z"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
      intro: "Dispatch trips, freight cost and vehicle papers.",
      registers: [
        {
          key: "trips", label: "Dispatch trips", store: "monthly", dateField: "date",
          fields: [
            F("date", "Date", "date", { required: true, def: todayISO }),
            F("lrNo", "LR / DC no.", "text"),
            F("vehicle", "Vehicle", "ref", { ref: "vehicles" }),
            F("driver", "Driver", "text"),
            F("from", "From", "select", { options: BRANCHES.concat(["Other"]) }),
            F("to", "Destination / party", "text", { required: true }),
            F("product", "Product", "text", { placeholder: "PROM, NPK, compost…" }),
            F("bags", "Bags", "number"),
            F("tonnes", "Qty (MT)", "number"),
            F("freight", "Freight", "money"),
            F("loading", "Loading / unloading", "money"),
            F("status", "Status", "select", { options: ["Planned", "Loaded", "In transit", "Delivered", "Cancelled"], def: "Planned" }),
            F("notes", "Notes", "text", { list: false })
          ],
          flags: function (r) {
            if (r.status === "In transit" && daysUntil(r.date) < -3) return [{ cls: "warn", text: "In transit " + (-daysUntil(r.date)) + "d" }];
            return [];
          }
        },
        {
          key: "vehicles", label: "Vehicles", store: "single", labelOf: function (r) { return r.vehicleNo; },
          sortBy: function (a, b) { return String(a.vehicleNo || "").localeCompare(String(b.vehicleNo || "")); },
          fields: [
            F("vehicleNo", "Vehicle no.", "text", { required: true, placeholder: "TN 32 AB 1234" }),
            F("type", "Type", "select", { options: ["Lorry", "Tipper", "Mini truck", "Tractor", "Loader / JCB", "Forklift", "Car / bike", "Other"] }),
            F("ownership", "Ownership", "select", { options: ["Own", "Hired", "Transporter"] }),
            F("transporter", "Owner / transporter", "text"),
            F("driver", "Driver", "text"),
            F("phone", "Phone", "text"),
            F("capacity", "Capacity (MT)", "number"),
            F("insurance", "Insurance expiry", "date"),
            F("fc", "FC expiry", "date"),
            F("permit", "Permit expiry", "date"),
            F("puc", "PUC expiry", "date")
          ],
          flags: function (r) { return expiryFlags(r, [["insurance", "Insurance"], ["fc", "FC"], ["permit", "Permit"], ["puc", "PUC"]]); }
        }
      ],
      kpis: function (S) {
        var trips = S.rows("trips").filter(function (r) { return r.status !== "Cancelled"; });
        var mt = trips.reduce(function (a, r) { return a + (Number(r.tonnes) || 0); }, 0);
        var fr = trips.reduce(function (a, r) { return a + (Number(r.freight) || 0) + (Number(r.loading) || 0); }, 0);
        var papers = S.rows("vehicles").reduce(function (a, r) { return a + S.flags("vehicles", r).length; }, 0);
        return [
          ["Trips", grp(trips.length)],
          ["Qty moved", num(mt) + " MT"],
          ["Freight + loading", inr(fr)],
          ["Cost per MT", mt ? inr(fr / mt) : "–"],
          ["In transit", grp(trips.filter(function (r) { return r.status === "In transit"; }).length)],
          ["Vehicle papers due", grp(papers), papers ? "bad" : "good"]
        ];
      }
    },
    {
      key: "supply", label: "Supply chain", color: "var(--accent)",
      icon: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
      intro: "Raw material and packing stock, job-work stock and purchase orders.",
      registers: [
        {
          key: "materials", label: "Stock items", store: "single", labelOf: function (r) { return r.name + (r.owner && r.owner !== "Own" ? " (" + r.owner + ")" : ""); },
          sortBy: function (a, b) { return String(a.name || "").localeCompare(String(b.name || "")); },
          fields: [
            F("name", "Item", "text", { required: true, placeholder: "Rock phosphate, press mud, HDPE bags…" }),
            F("category", "Category", "select", { options: ["Raw material", "Packing material", "Finished goods", "Job work (client stock)", "Consumables"] }),
            F("unit", "Unit", "select", { options: ["MT", "Kg", "Bags", "Nos", "Litres"] }),
            F("owner", "Owner", "text", { def: "Own", placeholder: "Own, or client name for job work" }),
            F("opening", "Opening stock", "number"),
            F("onHand", "In stock", "computed", { value: function (r) { return (Number(r.opening) || 0) + (Number(r.moved) || 0); }, fmt: "num" }),
            F("reorder", "Reorder level", "number"),
            F("lastRate", "Last rate", "money")
          ],
          flags: function (r) {
            var q = (Number(r.opening) || 0) + (Number(r.moved) || 0);
            if (q < 0) return [{ cls: "bad", text: "Negative stock" }];
            if (Number(r.reorder) > 0 && q <= Number(r.reorder)) return [{ cls: "bad", text: "Reorder" }];
            return [];
          }
        },
        {
          key: "moves", label: "Stock movements", store: "monthly", dateField: "date",
          fields: [
            F("date", "Date", "date", { required: true, def: todayISO }),
            F("material", "Item", "ref", { ref: "materials", required: true }),
            F("type", "Movement", "select", { options: Object.keys(MOVE_SIGN), required: true }),
            F("qty", "Qty", "number", { required: true }),
            F("ref", "Ref (GRN / invoice / batch)", "text"),
            F("party", "Supplier / client", "text"),
            F("notes", "Notes", "text", { list: false })
          ],
          // Every movement adds to or takes from the item's stock.
          hook: function (ctx) {
            function delta(r) { return r ? (MOVE_SIGN[r.type] || 0) * (Number(r.qty) || 0) : 0; }
            var mats = ctx.master("materials");
            if (ctx.old && ctx.old.materialId && mats && mats.rows[ctx.old.materialId]) ctx.increment("materials", ctx.old.materialId, "moved", -delta(ctx.old));
            if (ctx.row && ctx.row.materialId && mats && mats.rows[ctx.row.materialId]) ctx.increment("materials", ctx.row.materialId, "moved", delta(ctx.row));
          }
        },
        {
          key: "pos", label: "Purchase orders", store: "single",
          sortBy: function (a, b) { return String(b.poDate || "").localeCompare(String(a.poDate || "")); },
          fields: [
            F("poNo", "PO no.", "text", { required: true }),
            F("poDate", "PO date", "date", { def: todayISO }),
            F("supplier", "Supplier", "text", { required: true }),
            F("material", "Item", "ref", { ref: "materials" }),
            F("qty", "Qty", "number"),
            F("rate", "Rate", "money"),
            F("value", "Value", "computed", { value: function (r) { return (Number(r.qty) || 0) * (Number(r.rate) || 0); }, fmt: "money" }),
            F("expected", "Expected by", "date"),
            F("received", "Received qty", "number"),
            F("status", "Status", "select", { options: ["Open", "Partly received", "Received", "Cancelled"], def: "Open" })
          ],
          flags: function (r) {
            if ((r.status === "Open" || r.status === "Partly received") && r.expected && daysUntil(r.expected) < 0) return [{ cls: "bad", text: "Overdue " + (-daysUntil(r.expected)) + "d" }];
            return [];
          }
        }
      ],
      kpis: function (S) {
        var mats = S.rows("materials");
        var low = mats.filter(function (r) { return S.flags("materials", r).length; }).length;
        var open = S.rows("pos").filter(function (r) { return r.status === "Open" || r.status === "Partly received"; });
        var openVal = open.reduce(function (a, r) { return a + Math.max(0, (Number(r.qty) || 0) - (Number(r.received) || 0)) * (Number(r.rate) || 0); }, 0);
        var overdue = open.filter(function (r) { return S.flags("pos", r).length; }).length;
        return [
          ["Stock items", grp(mats.length)],
          ["Below reorder", grp(low), low ? "bad" : "good"],
          ["Open POs", grp(open.length)],
          ["Pending PO value", inr(openVal)],
          ["Overdue POs", grp(overdue), overdue ? "bad" : "good"]
        ];
      }
    },
    {
      key: "electrical", label: "Electrical", color: "var(--warn)",
      icon: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
      intro: "Motors, panels, transformer and DG set: service schedule, breakdowns and power use.",
      registers: [
        equipmentRegister(["Motor", "Panel / MCC", "Transformer", "DG set", "Capacitor bank", "VFD / starter", "Lighting", "Cabling", "Other"]),
        maintenanceRegister(),
        {
          key: "power", label: "Power & DG", store: "monthly", dateField: "date",
          fields: [
            F("date", "Date", "date", { required: true, def: todayISO }),
            F("branch", "Branch", "select", { options: BRANCHES }),
            F("units", "EB units (kWh)", "number"),
            F("dgHours", "DG run (hrs)", "number"),
            F("diesel", "Diesel (L)", "number"),
            F("pf", "Power factor", "number"),
            F("notes", "Notes", "text")
          ],
          flags: function (r) { return Number(r.pf) > 0 && Number(r.pf) < 0.9 ? [{ cls: "warn", text: "Low PF" }] : []; }
        }
      ],
      kpis: function (S) { return engKpis(S).concat([
        ["EB units", grp(S.rows("power").reduce(function (a, r) { return a + (Number(r.units) || 0); }, 0)) + " kWh"],
        ["DG diesel", grp(S.rows("power").reduce(function (a, r) { return a + (Number(r.diesel) || 0); }, 0)) + " L"]
      ]); }
    },
    {
      key: "mechanical", label: "Mechanical", color: "var(--teal)",
      icon: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/>',
      intro: "Granulator, dryer, crusher, conveyors and loaders: service schedule, breakdowns and spares.",
      registers: [
        equipmentRegister(["Granulator", "Dryer / cooler", "Crusher / pulveriser", "Mixer", "Conveyor / elevator", "Screen", "Bagging / stitching", "Loader / JCB", "Pump", "Compressor", "Boiler / furnace", "Other"]),
        maintenanceRegister(),
        {
          key: "spares", label: "Spares", store: "single", labelOf: function (r) { return r.part; },
          sortBy: function (a, b) { return String(a.part || "").localeCompare(String(b.part || "")); },
          fields: [
            F("part", "Spare part", "text", { required: true, placeholder: "Bearing 6310, V-belt B52…" }),
            F("forEquip", "For equipment", "text"),
            F("unit", "Unit", "select", { options: ["Nos", "Sets", "Kg", "Litres", "Metres"] }),
            F("onHand", "In stock", "number"),
            F("minLevel", "Minimum", "number"),
            F("location", "Kept at", "select", { options: BRANCHES }),
            F("lastRate", "Last rate", "money")
          ],
          flags: function (r) { return Number(r.minLevel) > 0 && (Number(r.onHand) || 0) <= Number(r.minLevel) ? [{ cls: "bad", text: "Reorder" }] : []; }
        }
      ],
      kpis: function (S) {
        var low = S.rows("spares").filter(function (r) { return S.flags("spares", r).length; }).length;
        return engKpis(S).concat([["Spares to reorder", grp(low), low ? "bad" : "good"]]);
      }
    }
  ];

  function engKpis(S) {
    var eq = S.rows("equipment").filter(function (r) { return r.status !== "Scrapped"; });
    var overdue = eq.filter(function (r) { return S.flags("equipment", r).some(function (f) { return f.cls === "bad"; }); }).length;
    var m = S.rows("maint");
    return [
      ["Equipment", grp(eq.length)],
      ["Needs attention", grp(overdue), overdue ? "bad" : "good"],
      ["Open jobs", grp(m.filter(function (r) { return r.status === "Open"; }).length)],
      ["Downtime", num(m.reduce(function (a, r) { return a + (Number(r.downtime) || 0); }, 0)) + " hrs"],
      ["Maintenance cost", inr(m.reduce(function (a, r) { return a + (Number(r.cost) || 0); }, 0))]
    ];
  }

  // ---------- data ----------
  var cache = {}; // docId -> { rows: {}, loaded: bool, promise }
  var state = { module: null, register: null, month: thisMonth(), editing: null, search: "" };

  function db() {
    if (!window.firebase || !window.__emrFirebaseApp) return null;
    try { return firebase.firestore(); } catch (e) { return null; }
  }
  function modByKey(k) { for (var i = 0; i < MODULES.length; i++) if (MODULES[i].key === k) return MODULES[i]; return null; }
  function regByKey(mod, k) { for (var i = 0; i < mod.registers.length; i++) if (mod.registers[i].key === k) return mod.registers[i]; return null; }
  function docIdFor(mod, reg, month) { return "erp__" + mod.key + "__" + reg.key + (reg.store === "monthly" ? "__" + month : ""); }

  function load(docId, force) {
    var c = cache[docId];
    if (c && (c.loaded || c.promise) && !force) return c.promise || Promise.resolve(c);
    var d = db();
    if (!d) return Promise.reject(new Error("The database is not connected yet."));
    c = cache[docId] = cache[docId] || { rows: {}, loaded: false };
    c.promise = d.collection(COLL).doc(docId).get().then(function (snap) {
      c.rows = (snap.exists && snap.data().rows) || {};
      c.loaded = true; c.error = null; c.promise = null;
      return c;
    }, function (e) { c.promise = null; c.error = e; throw e; });
    return c.promise;
  }

  function scope(mod) {
    var S = {
      rows: function (regKey) {
        var reg = regByKey(mod, regKey); if (!reg) return [];
        var c = cache[docIdFor(mod, reg, state.month)];
        if (!c) return [];
        return Object.keys(c.rows).map(function (id) { var r = c.rows[id]; r.id = id; return r; });
      },
      flags: function (regKey, r) { var reg = regByKey(mod, regKey); return reg && reg.flags ? reg.flags(r) : []; }
    };
    return S;
  }

  // ---------- UI shell ----------
  var CSS = [
    ".erp-rail{position:fixed;left:0;top:0;bottom:0;width:64px;z-index:50;display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 0;background:var(--surface);border-right:1px solid var(--border);box-shadow:var(--shadow)}",
    ".erp-rail button{position:relative;width:46px;height:46px;border-radius:12px;border:none;background:transparent;color:var(--ink-2);cursor:pointer;display:flex;align-items:center;justify-content:center}",
    ".erp-rail button svg{width:23px;height:23px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}",
    ".erp-rail button:hover{background:var(--surface-2);color:var(--ink)}",
    ".erp-rail button.active{background:var(--brand-soft);color:var(--brand)}",
    ".erp-rail button.active::before{content:'';position:absolute;left:-9px;top:10px;bottom:10px;width:3px;border-radius:3px;background:var(--brand)}",
    ".erp-rail button:focus-visible{outline:2px solid var(--brand);outline-offset:2px}",
    ".erp-rail .tip{position:absolute;left:56px;top:50%;transform:translateY(-50%);white-space:nowrap;background:var(--ink);color:var(--bg);font:600 .78rem/1 'IBM Plex Sans',system-ui,sans-serif;padding:7px 10px;border-radius:7px;opacity:0;pointer-events:none;transition:opacity .12s}",
    ".erp-rail button:hover .tip,.erp-rail button:focus-visible .tip{opacity:1}",
    ".erp-rail .sep{width:30px;height:1px;background:var(--border);margin:4px 0}",
    ".erp-rail .lbl{display:none}",
    "html:not([data-erp-rail]) .erp-rail{display:none}",
    "html[data-erp-rail] body{padding-left:64px}",
    "html[data-reviewer] .erp-rail{display:none} html[data-reviewer] body{padding-left:0}",
    "@media (max-width:760px){.erp-rail{top:auto;right:0;width:auto;height:58px;flex-direction:row;justify-content:space-around;padding:4px 6px;border-right:none;border-top:1px solid var(--border)}",
    " .erp-rail button{flex:1;height:50px;flex-direction:column;gap:2px} .erp-rail .tip{display:none} .erp-rail .sep{display:none} .erp-rail .lbl{display:block;font:600 .62rem/1 'IBM Plex Sans',system-ui,sans-serif}",
    " .erp-rail button.active::before{left:20%;right:20%;top:-4px;bottom:auto;width:auto;height:3px}",
    " html[data-erp-rail] body{padding-left:0;padding-bottom:62px}}",
    "html[data-erp] #appRoot>.panel,html[data-erp] #appRoot>nav.tabs,html[data-erp] #appRoot>.fy-bar{display:none!important}",
    "#erpRoot{display:none;margin-top:18px} html[data-erp] #erpRoot{display:block}",
    ".erp-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}",
    ".erp-head .ico{width:40px;height:40px;border-radius:11px;display:flex;align-items:center;justify-content:center;color:#fff}",
    ".erp-head .ico svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}",
    ".erp-head h2{margin:0;font-size:1.25rem} .erp-head .muted{font-size:.82rem}",
    ".erp-head .grow{flex:1}",
    ".erp-head input[type=month]{font-family:inherit;font-size:.85rem;background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:6px 9px;color:var(--ink)}",
    ".erp-subtabs{display:flex;gap:4px;border-bottom:1px solid var(--border);margin-bottom:14px;overflow-x:auto}",
    ".erp-subtabs button{font-family:inherit;font-size:.88rem;font-weight:600;color:var(--ink-2);background:none;border:none;padding:10px 14px;cursor:pointer;border-bottom:2px solid transparent;white-space:nowrap}",
    ".erp-subtabs button.active{color:var(--brand);border-bottom-color:var(--brand)}",
    ".erp-subtabs .n{font-size:.7rem;color:var(--muted);margin-left:4px}",
    ".erp-alerts{list-style:none;margin:0;padding:0} .erp-alerts li{display:flex;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--border);font-size:.85rem} .erp-alerts li:last-child{border-bottom:none}",
    ".erp-flag{display:inline-block;font-size:.7rem;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap;margin:1px 3px 1px 0}",
    ".erp-flag.bad{background:var(--bad-soft);color:var(--bad)} .erp-flag.warn{background:var(--accent-soft);color:var(--warn)} .erp-flag.ok{background:var(--brand-soft);color:var(--good)}",
    ".erp-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px} .erp-tools input[type=search]{flex:1;min-width:160px;font-family:inherit;font-size:.86rem;background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:8px 10px;color:var(--ink)}",
    ".erp-actions{white-space:nowrap} .erp-actions button{font-family:inherit;font-size:.76rem;font-weight:600;background:none;border:none;cursor:pointer;padding:2px 6px;color:var(--brand)} .erp-actions button.del{color:var(--bad)}",
    "#erpRoot form.entry-form .wide{grid-column:span 2} #erpRoot .form-btns{display:flex;gap:8px;align-items:end}",
    "#erpRoot .kpi .value{font-size:1.15rem}",
    ".erp-msg{font-size:.82rem;margin-top:8px;min-height:1em} .erp-msg.bad{color:var(--bad)} .erp-msg.good{color:var(--good)}"
  ].join("\n");

  var HOME_ICON = '<path d="M4 20V10l8-6 8 6v10"/><path d="M9 20v-6h6v6"/>';
  function svg(path) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + path + "</svg>"; }

  function buildShell() {
    var st = document.createElement("style"); st.textContent = CSS; document.head.appendChild(st);
    var app = document.getElementById("appRoot"); if (!app) return false;

    var rail = document.createElement("nav");
    rail.className = "erp-rail"; rail.setAttribute("aria-label", "Modules");
    var html = '<button type="button" data-erp-go="" class="active" aria-label="Accounts tracker">' + svg(HOME_ICON) + '<span class="tip">Accounts tracker</span><span class="lbl">Accounts</span></button><div class="sep"></div>';
    MODULES.forEach(function (m) {
      html += '<button type="button" data-erp-go="' + m.key + '" aria-label="' + esc(m.label) + '">' + svg(m.icon) + '<span class="tip">' + esc(m.label) + '</span><span class="lbl">' + esc(m.label.split(" ")[0]) + "</span></button>";
    });
    rail.innerHTML = html;
    app.appendChild(rail);
    rail.addEventListener("click", function (e) {
      var b = e.target.closest("[data-erp-go]"); if (!b) return;
      openModule(b.getAttribute("data-erp-go") || null, true);
    });

    var root = document.createElement("div"); root.id = "erpRoot";
    var tabs = app.querySelector("nav.tabs");
    if (tabs && tabs.parentNode === app) app.insertBefore(root, tabs); else app.appendChild(root);
    root.addEventListener("click", onRootClick);
    root.addEventListener("submit", onSubmit);
    root.addEventListener("input", function (e) {
      if (e.target.id === "erpSearch") { state.search = e.target.value; renderTable(); }
    });
    root.addEventListener("change", function (e) {
      if (e.target.id === "erpMonth" && e.target.value) { state.month = e.target.value; state.editing = null; renderModule(); }
    });
    document.documentElement.setAttribute("data-erp-rail", "");
    return true;
  }

  function openModule(key, push) {
    var mod = key ? modByKey(key) : null;
    document.querySelectorAll(".erp-rail [data-erp-go]").forEach(function (b) {
      b.classList.toggle("active", (b.getAttribute("data-erp-go") || null) === (mod ? mod.key : null));
    });
    if (!mod) {
      document.documentElement.removeAttribute("data-erp");
      state.module = null;
      if (push && /^#erp-/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
      return;
    }
    if (state.module !== mod.key) { state.module = mod.key; state.register = mod.registers[0].key; state.editing = null; state.search = ""; }
    document.documentElement.setAttribute("data-erp", mod.key);
    if (push) history.replaceState(null, "", "#erp-" + mod.key);
    window.scrollTo({ top: 0 });
    renderModule();
  }

  // ---------- rendering ----------
  function curMod() { return modByKey(state.module); }
  function curReg() { var m = curMod(); return m && regByKey(m, state.register); }

  function renderModule() {
    var mod = curMod(), root = document.getElementById("erpRoot");
    if (!mod || !root) return;
    var hasMonthly = mod.registers.some(function (r) { return r.store === "monthly"; });
    root.innerHTML =
      '<div class="erp-head"><div class="ico" style="background:' + mod.color + '">' + svg(mod.icon) + '</div>' +
      '<div class="grow"><h2>' + esc(mod.label) + '</h2><div class="muted">' + esc(mod.intro) + "</div></div>" +
      (hasMonthly ? '<label class="muted" for="erpMonth">Month</label><input type="month" id="erpMonth" value="' + state.month + '">' : "") +
      '<button type="button" class="btn btn-ghost" data-erp-act="reload" title="Load the latest data">Refresh</button></div>' +
      '<div class="kpi-row" id="erpKpis"></div>' +
      '<div class="card" id="erpAlertsCard" hidden><h2>Needs attention</h2><ul class="erp-alerts" id="erpAlerts"></ul></div>' +
      '<div class="erp-subtabs" id="erpSubtabs"></div>' +
      '<div class="card" id="erpFormCard"></div>' +
      '<div class="card"><div class="erp-tools"><input type="search" id="erpSearch" placeholder="Search…" value="' + esc(state.search) + '">' +
      '<button type="button" class="btn btn-ghost" data-erp-act="csv">Download CSV</button></div><div id="erpTable"><div class="empty-state">Loading…</div></div></div>';
    renderSubtabs();
    loadModule(mod, false);
  }

  function loadModule(mod, force) {
    var ids = mod.registers.map(function (r) { return docIdFor(mod, r, state.month); });
    var k = document.getElementById("erpKpis"); if (k && !ids.every(function (id) { return cache[id] && cache[id].loaded; })) k.innerHTML = '<div class="muted">Loading…</div>';
    Promise.all(ids.map(function (id) { return load(id, force); })).then(function () {
      if (curMod() !== mod) return;
      renderAll();
    }, function (e) {
      if (curMod() !== mod) return;
      var quota = e && (e.code === "resource-exhausted" || /quota/i.test(e.message || ""));
      var msg = quota ? "Today's free database limit is used up, so this module can't load. It resets at about 1:30 PM India time." : "Could not load this module: " + esc(e && e.message || e);
      document.getElementById("erpTable").innerHTML = '<div class="empty-state">' + msg + "</div>";
      if (k) k.innerHTML = "";
    });
  }

  function renderAll() { renderKpis(); renderAlerts(); renderSubtabs(); renderForm(); renderTable(); }

  function renderKpis() {
    var mod = curMod(), el = document.getElementById("erpKpis"); if (!el) return;
    var monthNote = mod.registers.some(function (r) { return r.store === "monthly"; }) ? monthLabel(state.month) : "";
    el.innerHTML = mod.kpis(scope(mod)).map(function (k) {
      return '<div class="kpi"><div class="label">' + esc(k[0]) + '</div><div class="value' + (k[2] ? " " + k[2] : "") + '">' + esc(k[1]) + "</div></div>";
    }).join("");
    el.title = monthNote ? "Logs and costs are for " + monthNote : "";
  }

  function renderAlerts() {
    var mod = curMod(), S = scope(mod), items = [];
    mod.registers.forEach(function (reg) {
      if (!reg.flags) return;
      S.rows(reg.key).forEach(function (r) {
        var fl = reg.flags(r);
        if (!fl.length) return;
        var name = reg.labelOf ? reg.labelOf(r) : [fmtDate(r[reg.dateField]), r.equipment || r.to || r.poNo || r.supplier || ""].filter(Boolean).join(" · ");
        items.push({ bad: fl.some(function (f) { return f.cls === "bad"; }), html: fl.map(flagHtml).join("") + "<span><b>" + esc(reg.label) + ":</b> " + esc(name) + "</span>", reg: reg.key, id: r.id });
      });
    });
    items.sort(function (a, b) { return (b.bad ? 1 : 0) - (a.bad ? 1 : 0); });
    var card = document.getElementById("erpAlertsCard");
    card.hidden = !items.length;
    document.getElementById("erpAlerts").innerHTML = items.slice(0, 12).map(function (i) {
      return '<li>' + i.html + ' <button type="button" class="btn-danger-ghost" style="color:var(--brand)" data-erp-act="edit" data-reg="' + i.reg + '" data-id="' + esc(i.id) + '">Open</button></li>';
    }).join("") + (items.length > 12 ? '<li class="muted">+ ' + (items.length - 12) + " more</li>" : "");
  }

  function flagHtml(f) { return '<span class="erp-flag ' + f.cls + '">' + esc(f.text) + "</span>"; }

  function renderSubtabs() {
    var mod = curMod(), S = scope(mod), el = document.getElementById("erpSubtabs"); if (!el) return;
    el.innerHTML = mod.registers.map(function (r) {
      var c = cache[docIdFor(mod, r, state.month)];
      var n = c && c.loaded ? S.rows(r.key).length : "";
      return '<button type="button" data-erp-act="reg" data-reg="' + r.key + '" class="' + (r.key === state.register ? "active" : "") + '">' + esc(r.label) + (n !== "" ? '<span class="n">' + n + "</span>" : "") + "</button>";
    }).join("");
  }

  function fieldValue(reg, f, r) {
    if (f.type === "computed") return f.value(r);
    return r[f.key];
  }
  function fmtCell(f, v) {
    var t = f.type === "computed" ? f.fmt : f.type;
    if (v === "" || v == null) return "";
    if (t === "date") return fmtDate(v);
    if (t === "money") return inr(v);
    if (t === "number" || t === "num") return num(v);
    return String(v);
  }

  function renderForm() {
    var mod = curMod(), reg = curReg(), el = document.getElementById("erpFormCard"); if (!el) return;
    var editing = state.editing && state.editing.reg === reg.key ? state.editing : null;
    var row = editing ? editing.row : {};
    var S = scope(mod);
    var html = "<h2>" + (editing ? "Edit " : "Add to ") + esc(reg.label.toLowerCase()) + "</h2>" +
      (reg.store === "monthly" ? '<p class="hint">Showing ' + esc(monthLabel(state.month)) + ". Entries are filed under the month of their date.</p>" : '<p class="hint">Required fields are marked *.</p>') +
      '<form class="entry-form" id="erpForm" autocomplete="off">';
    reg.fields.forEach(function (f) {
      if (f.type === "computed") return;
      var id = "erpF_" + f.key, req = f.required ? " required" : "";
      var val = row[f.key];
      if (!editing && (val === undefined || val === "")) val = typeof f.def === "function" ? f.def() : (f.def || "");
      var lab = '<label for="' + id + '">' + esc(f.label) + (f.required ? " *" : "") + "</label>";
      var input;
      if (f.type === "select") {
        var opts = f.options.slice(); if (val && opts.indexOf(val) < 0) opts.push(val);
        input = '<select id="' + id + '" name="' + f.key + '"' + req + ">" + (f.required ? "" : '<option value=""></option>') +
          opts.map(function (o) { return "<option" + (o === val ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("") + "</select>";
      } else if (f.type === "ref") {
        var refReg = regByKey(mod, f.ref);
        var list = S.rows(f.ref).slice().sort(refReg.sortBy || function () { return 0; });
        var sel = row[f.key + "Id"] || "";
        input = '<select id="' + id + '" name="' + f.key + '"' + req + '><option value="">' + (list.length ? "" : "Add " + esc(refReg.label.toLowerCase()) + " first") + "</option>" +
          list.map(function (r) { return '<option value="' + esc(r.id) + '"' + (r.id === sel ? " selected" : "") + ">" + esc(refReg.labelOf(r)) + "</option>"; }).join("") +
          (sel && !list.some(function (r) { return r.id === sel; }) ? '<option value="' + esc(sel) + '" selected>' + esc(row[f.key]) + "</option>" : "") + "</select>";
      } else {
        var type = f.type === "date" ? "date" : (f.type === "number" || f.type === "money") ? "number" : "text";
        input = '<input id="' + id + '" name="' + f.key + '" type="' + type + '"' + (type === "number" ? ' step="any"' : "") + req +
          (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : "") + ' value="' + esc(val == null ? "" : val) + '">';
      }
      html += '<div class="field' + (f.key === "notes" || f.key === "problem" || f.key === "action" ? " wide" : "") + '">' + lab + input + "</div>";
    });
    html += '<div class="form-btns"><button type="submit" class="btn btn-primary">' + (editing ? "Save changes" : "Add") + "</button>" +
      (editing ? '<button type="button" class="btn btn-ghost" data-erp-act="cancel">Cancel</button>' : "") + "</div></form>" +
      '<div class="erp-msg" id="erpMsg"></div>';
    el.innerHTML = html;
  }

  function sortedRows(reg) {
    var rows = scope(curMod()).rows(reg.key).slice();
    if (reg.store === "monthly") rows.sort(function (a, b) { return String(b[reg.dateField]).localeCompare(String(a[reg.dateField])) || String(b.createdAt || "").localeCompare(String(a.createdAt || "")); });
    else if (reg.sortBy) rows.sort(reg.sortBy);
    return rows;
  }

  function renderTable() {
    var reg = curReg(), el = document.getElementById("erpTable"); if (!el || !reg) return;
    var cols = reg.fields.filter(function (f) { return f.list !== false; });
    var q = state.search.trim().toLowerCase();
    var rows = sortedRows(reg).filter(function (r) {
      if (!q) return true;
      return cols.some(function (f) { return String(fmtCell(f, fieldValue(reg, f, r)) || "").toLowerCase().indexOf(q) >= 0; });
    });
    if (!rows.length) {
      el.innerHTML = '<div class="empty-state">' + (q ? "Nothing matches your search." : reg.store === "monthly" ? "No entries for " + esc(monthLabel(state.month)) + " yet." : "Nothing added yet. Use the form above to add the first one.") + "</div>";
      return;
    }
    var numeric = function (f) { var t = f.type === "computed" ? f.fmt : f.type; return t === "number" || t === "money" || t === "num"; };
    var html = '<div class="table-wrap"><table><thead><tr>' + cols.map(function (f) { return "<th" + (numeric(f) ? ' class="num"' : "") + ">" + esc(f.label) + "</th>"; }).join("") +
      (reg.flags ? "<th>Alerts</th>" : "") + "<th></th></tr></thead><tbody>";
    rows.forEach(function (r) {
      html += "<tr>" + cols.map(function (f) { return "<td" + (numeric(f) ? ' class="num"' : "") + ">" + esc(fmtCell(f, fieldValue(reg, f, r))) + "</td>"; }).join("") +
        (reg.flags ? "<td>" + reg.flags(r).map(flagHtml).join("") + "</td>" : "") +
        '<td class="erp-actions"><button type="button" data-erp-act="edit" data-reg="' + reg.key + '" data-id="' + esc(r.id) + '">Edit</button>' +
        '<button type="button" class="del" data-erp-act="del" data-id="' + esc(r.id) + '">Delete</button></td></tr>';
    });
    // totals for numeric columns on logs
    if (reg.store === "monthly") {
      html += '<tr style="font-weight:700">' + cols.map(function (f, i) {
        if (i === 0) return "<td>Total (" + rows.length + ")</td>";
        if (!numeric(f) || f.key === "pf") return "<td></td>";
        var s = rows.reduce(function (a, r) { return a + (Number(fieldValue(reg, f, r)) || 0); }, 0);
        return '<td class="num">' + esc(fmtCell(f, s)) + "</td>";
      }).join("") + (reg.flags ? "<td></td>" : "") + "<td></td></tr>";
    }
    el.innerHTML = html + "</tbody></table></div>";
  }

  // ---------- actions ----------
  function msg(text, cls) { var m = document.getElementById("erpMsg"); if (m) { m.textContent = text; m.className = "erp-msg " + (cls || ""); } }

  function onRootClick(e) {
    var b = e.target.closest("[data-erp-act]"); if (!b) return;
    var act = b.getAttribute("data-erp-act"), mod = curMod();
    if (act === "reg") { state.register = b.getAttribute("data-reg"); state.editing = null; state.search = ""; var s = document.getElementById("erpSearch"); if (s) s.value = ""; renderSubtabs(); renderForm(); renderTable(); }
    else if (act === "reload") { loadModule(mod, true); }
    else if (act === "cancel") { state.editing = null; renderForm(); }
    else if (act === "csv") { downloadCsv(); }
    else if (act === "edit") {
      var regKey = b.getAttribute("data-reg"), id = b.getAttribute("data-id");
      var reg = regByKey(mod, regKey); var c = cache[docIdFor(mod, reg, state.month)];
      var row = c && c.rows[id]; if (!row) return;
      state.register = regKey;
      state.editing = { reg: regKey, id: id, row: JSON.parse(JSON.stringify(row)) };
      renderSubtabs(); renderForm(); renderTable();
      document.getElementById("erpFormCard").scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (act === "del") {
      if (b.getAttribute("data-armed") !== "1") {
        b.setAttribute("data-armed", "1"); b.textContent = "Tap again to delete";
        setTimeout(function () { if (b.isConnected) { b.removeAttribute("data-armed"); b.textContent = "Delete"; } }, 4000);
        return;
      }
      removeRow(b.getAttribute("data-id"));
    }
  }

  // Builds one write batch: the row itself plus anything its hook changes
  // (stock levels, last-serviced dates). Returns a function that applies the
  // same change to the local copy once the batch succeeds.
  function makeCtx(mod, batch, d) {
    var local = [];
    var FV = firebase.firestore.FieldValue;
    return {
      master: function (key) { var r = regByKey(mod, key); return r && cache[docIdFor(mod, r, state.month)]; },
      increment: function (regKey, id, field, by) {
        if (!by) return;
        var reg = regByKey(mod, regKey), docId = docIdFor(mod, reg, state.month), upd = {};
        upd["rows." + id + "." + field] = FV.increment(by);
        batch.update(d.collection(COLL).doc(docId), upd);
        local.push(function () { var r = cache[docId].rows[id]; if (r) r[field] = (Number(r[field]) || 0) + by; });
      },
      update: function (regKey, id, field, value) {
        var reg = regByKey(mod, regKey), docId = docIdFor(mod, reg, state.month), upd = {};
        upd["rows." + id + "." + field] = value;
        batch.update(d.collection(COLL).doc(docId), upd);
        local.push(function () { var r = cache[docId].rows[id]; if (r) r[field] = value; });
      },
      applyLocal: function () { local.forEach(function (fn) { fn(); }); }
    };
  }

  function onSubmit(e) {
    if (e.target.id !== "erpForm") return;
    e.preventDefault();
    var mod = curMod(), reg = curReg(), d = db();
    if (!d) { msg("The database is not connected, so this can't be saved right now.", "bad"); return; }
    var form = e.target, row = {}, S = scope(mod);
    reg.fields.forEach(function (f) {
      if (f.type === "computed") return;
      var el = form.elements[f.key]; if (!el) return;
      var v = el.value.trim ? el.value.trim() : el.value;
      if (f.type === "number" || f.type === "money") row[f.key] = v === "" ? null : Number(v);
      else if (f.type === "ref") {
        row[f.key + "Id"] = v;
        var refReg = regByKey(mod, f.ref), hit = S.rows(f.ref).filter(function (r) { return r.id === v; })[0];
        row[f.key] = hit ? refReg.labelOf(hit) : (state.editing && state.editing.row[f.key + "Id"] === v ? state.editing.row[f.key] : "");
      } else row[f.key] = v;
    });
    var editing = state.editing && state.editing.reg === reg.key ? state.editing : null;
    var id = editing ? editing.id : newId();
    var now = new Date().toISOString();
    row.createdAt = editing && editing.row.createdAt || now;
    row.updatedAt = now;

    var oldDocId = editing ? docIdFor(mod, reg, reg.store === "monthly" ? String(editing.row[reg.dateField]).slice(0, 7) : state.month) : null;
    var newMonth = reg.store === "monthly" ? String(row[reg.dateField]).slice(0, 7) : state.month;
    var newDocId = docIdFor(mod, reg, newMonth);

    var batch = d.batch(), FV = firebase.firestore.FieldValue;
    if (oldDocId && oldDocId !== newDocId) {
      var del = {}; del["rows." + id] = FV.delete();
      batch.update(d.collection(COLL).doc(oldDocId), del);
    }
    var payload = { kind: "erp", module: mod.key, register: reg.key, rows: {} };
    var stored = {}; for (var k in row) if (k !== "id") stored[k] = row[k];
    payload.rows[id] = stored;
    if (editing && oldDocId === newDocId) {
      // write every field by path, so cleared fields really clear while a
      // stock total kept by movements ("moved") is left untouched
      var upd = {}; for (var fk in stored) upd["rows." + id + "." + fk] = stored[fk];
      batch.update(d.collection(COLL).doc(newDocId), upd);
    } else {
      batch.set(d.collection(COLL).doc(newDocId), payload, { merge: true });
    }
    var ctx = makeCtx(mod, batch, d);
    ctx.row = row; ctx.old = editing ? editing.row : null;
    if (reg.hook) reg.hook(ctx);

    var btn = form.querySelector("button[type=submit]"); btn.disabled = true; msg("Saving…");
    batch.commit().then(function () {
      if (oldDocId && oldDocId !== newDocId && cache[oldDocId]) delete cache[oldDocId].rows[id];
      if (editing && editing.row.moved != null) stored.moved = editing.row.moved;
      if (cache[newDocId]) { var prev = cache[newDocId].rows[id]; if (prev && prev.moved != null) stored.moved = prev.moved; cache[newDocId].rows[id] = stored; }
      ctx.applyLocal();
      var moved = newMonth !== state.month;
      state.editing = null;
      renderAll();
      msg(moved ? "Saved under " + monthLabel(newMonth) + ". Change the month above to see it." : "Saved.", "good");
    }, function (err) {
      btn.disabled = false;
      var quota = err && (err.code === "resource-exhausted");
      msg(quota ? "Not saved: today's free database limit is used up. Try again after about 1:30 PM India time." : "Not saved: " + (err && err.message || err), "bad");
    });
  }

  function removeRow(id) {
    var mod = curMod(), reg = curReg(), d = db(); if (!d) return;
    var docId = docIdFor(mod, reg, state.month), c = cache[docId], row = c && c.rows[id]; if (!row) return;
    var batch = d.batch(), del = {};
    del["rows." + id] = firebase.firestore.FieldValue.delete();
    batch.update(d.collection(COLL).doc(docId), del);
    var ctx = makeCtx(mod, batch, d);
    ctx.row = null; ctx.old = row;
    if (reg.hook && reg.key === "moves") reg.hook(ctx); // undo the stock effect
    batch.commit().then(function () {
      delete c.rows[id]; ctx.applyLocal();
      if (state.editing && state.editing.id === id) state.editing = null;
      renderAll(); msg("Deleted.", "good");
    }, function (err) { msg("Not deleted: " + (err && err.message || err), "bad"); });
  }

  function downloadCsv() {
    var mod = curMod(), reg = curReg();
    var cols = reg.fields;
    var lines = [cols.map(function (f) { return f.label; }).concat(reg.flags ? ["Alerts"] : [])];
    sortedRows(reg).forEach(function (r) {
      lines.push(cols.map(function (f) { var v = fieldValue(reg, f, r); return v == null ? "" : v; }).concat(reg.flags ? [reg.flags(r).map(function (x) { return x.text; }).join("; ")] : []));
    });
    var csv = lines.map(function (l) { return l.map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(","); }).join("\n");
    var blob = new Blob(["﻿" + csv], { type: "text/csv" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "EMR_" + mod.label.replace(/\s+/g, "_") + "_" + reg.label.replace(/\s+/g, "_") + (reg.store === "monthly" ? "_" + state.month : "") + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }

  // ---------- Dashboard: EMR Groups product showcase with a 3D tilt ----------
  var SHOW_CSS = [
    ".emr-show{display:grid;grid-template-columns:minmax(200px,300px) 1fr;gap:26px;align-items:center;overflow:hidden}",
    ".emr-show .stage{perspective:900px;display:flex;justify-content:center;padding:8px 0}",
    ".emr-show .poster{width:100%;max-width:280px;border-radius:12px;cursor:zoom-in;transform-style:preserve-3d;transform:rotateY(-16deg) rotateX(5deg);transition:transform .25s ease-out,box-shadow .25s;box-shadow:18px 22px 36px rgba(10,40,20,.32),2px 2px 0 rgba(255,255,255,.4) inset;will-change:transform;position:relative}",
    ".emr-show .poster img{display:block;width:100%;border-radius:12px}",
    ".emr-show .poster::after{content:'';position:absolute;inset:0;border-radius:12px;pointer-events:none;background:linear-gradient(115deg,rgba(255,255,255,.35) 0%,rgba(255,255,255,0) 38%);mix-blend-mode:screen}",
    ".emr-show .poster:hover{box-shadow:0 30px 50px rgba(10,40,20,.38)}",
    ".emr-show h2{font-size:1.2rem;margin:0 0 4px} .emr-show .lines{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 0}",
    ".emr-show .lines span{font-size:.8rem;font-weight:600;padding:6px 12px;border-radius:999px;background:var(--brand-soft);color:var(--brand);box-shadow:0 2px 0 rgba(31,109,76,.25);transform:translateZ(0)}",
    ".emr-show .lines span b{font-weight:700;color:var(--ink)}",
    "@media (max-width:640px){.emr-show{grid-template-columns:1fr;gap:12px} .emr-show .poster{max-width:220px}}",
    "@media (prefers-reduced-motion:reduce){.emr-show .poster{transform:none!important;transition:none}}",
    ".emr-lightbox{position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.82);display:flex;align-items:center;justify-content:center;padding:16px;cursor:zoom-out}",
    ".emr-lightbox img{max-width:100%;max-height:100%;border-radius:10px;box-shadow:0 20px 60px rgba(0,0,0,.5)}"
  ].join("\n");
  var PRODUCT_LINES = [
    ["Granulated NPK", "17:17:17 · 20:20:0 · 12:12:12 · 20:0:10"],
    ["Organic", "City & vermi compost · PROM · bio manure"],
    ["NPK hand mixing", "No. 18 · 12 · 10 · 7"],
    ["Soil conditioner", "CMS · PROM"],
    ["Liquid pesticides", "Bristo range"],
    ["Liquid bio", "My Humic, Amino, Flora…"]
  ];
  function buildShowcase() {
    var panel = document.getElementById("panel-dashboard");
    if (!panel || document.getElementById("emrShowcase")) return;
    var st = document.createElement("style"); st.textContent = SHOW_CSS; document.head.appendChild(st);
    var card = document.createElement("div");
    card.className = "card emr-show"; card.id = "emrShowcase";
    card.innerHTML = '<div class="stage"><div class="poster" role="button" tabindex="0" aria-label="Open the EMR Groups product poster"><img src="emr-products.jpg" alt="EMR Groups product range poster" loading="lazy"></div></div>' +
      '<div><h2>EMR Groups · Raja Agro Industries</h2><div class="muted">Trusted agricultural solutions since 1970. Tap the poster to see it full size.</div>' +
      '<div class="lines">' + PRODUCT_LINES.map(function (l) { return "<span><b>" + esc(l[0]) + "</b> · " + esc(l[1]) + "</span>"; }).join("") + "</div></div>";
    panel.insertBefore(card, panel.firstChild);
    var poster = card.querySelector(".poster"), rest = "rotateY(-16deg) rotateX(5deg)";
    function tilt(e) {
      var r = poster.getBoundingClientRect(), pt = e.touches ? e.touches[0] : e;
      var x = (pt.clientX - r.left) / r.width - 0.5, y = (pt.clientY - r.top) / r.height - 0.5;
      poster.style.transform = "rotateY(" + (x * 22).toFixed(1) + "deg) rotateX(" + (-y * 18).toFixed(1) + "deg) scale(1.03)";
    }
    poster.addEventListener("mousemove", tilt);
    poster.addEventListener("mouseleave", function () { poster.style.transform = rest; });
    poster.addEventListener("touchmove", tilt, { passive: true });
    poster.addEventListener("touchend", function () { poster.style.transform = rest; });
    function open() {
      var lb = document.createElement("div"); lb.className = "emr-lightbox";
      lb.innerHTML = '<img src="emr-products.jpg" alt="EMR Groups product range poster">';
      lb.addEventListener("click", function () { lb.remove(); });
      document.addEventListener("keydown", function k(ev) { if (ev.key === "Escape") { lb.remove(); document.removeEventListener("keydown", k); } });
      document.body.appendChild(lb);
    }
    poster.addEventListener("click", open);
    poster.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
  }

  // ---------- start ----------
  function start() {
    buildShowcase();
    if (!buildShell()) return;
    var m = /^#erp-([a-z]+)/.exec(location.hash);
    if (m && modByKey(m[1])) {
      // wait for the main script to connect to the database
      var tries = 0;
      (function wait() { if (db() || tries++ > 40) openModule(m[1], false); else setTimeout(wait, 150); })();
    }
    // the existing "Batch Book" deep link and tab clicks return to Accounts
    document.addEventListener("click", function (e) { if (e.target.closest("#appRoot nav.tabs .tab-btn") && state.module) openModule(null, true); });
  }
  window.emrErp = { open: function (k) { openModule(k, true); }, modules: MODULES };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
