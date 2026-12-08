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

  var MARKETING_ICON = '<path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z"/><path d="M15 9a3 3 0 0 1 0 6M18 6.5a7 7 0 0 1 0 11"/>';
  var BROCHURES = [
    { file: "emr-products.jpg", title: "EMR Groups product range", sub: "Raja Agro Industries · all product lines on one page",
      lines: ["Granulated NPK 17:17:17 · 20:20:0 · 12:12:12 · 20:0:10", "Organic: city & vermi compost, PROM, bio manure", "NPK hand mixing No. 18 · 12 · 10 · 7", "Soil conditioner: CMS, PROM", "Liquid pesticides: Bristo range", "Liquid bio: My Humic, Amino, Flora…"] }
  ];
  var PAGES = {
    marketing: { key: "marketing", label: "Marketing", color: "linear-gradient(145deg,#e0609a,#a3306a)", icon: MARKETING_ICON, custom: renderMarketing, wire: wireMarketing }
  };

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
  function modByKey(k) { if (PAGES[k]) return PAGES[k]; for (var i = 0; i < MODULES.length; i++) if (MODULES[i].key === k) return MODULES[i]; return null; }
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

  // ---------- left menu (every tracker tab + the ERP modules) ----------
  var SIDE_CSS = [
    ".emr-side{position:fixed;left:0;top:0;bottom:0;width:236px;z-index:60;display:flex;flex-direction:column;overflow:hidden;color:#cfe0d6;font-family:'IBM Plex Sans',system-ui,-apple-system,'Segoe UI',sans-serif;background:linear-gradient(180deg,#123527 0%,#0e2a1f 100%);box-shadow:1px 0 0 rgba(0,0,0,.25),4px 0 18px rgba(8,30,20,.18);transition:width .2s ease,transform .25s ease}",
    ".emr-side .head{display:flex;align-items:center;gap:10px;padding:14px 14px 12px;border-bottom:1px solid rgba(255,255,255,.07)}",
    ".emr-side .head .logo3d{width:40px;height:40px;flex:none;perspective:300px;display:block}",
    ".emr-side .head .logo3d img{width:100%;height:100%;display:block;border-radius:50%;box-shadow:0 0 0 2px #e8b84a,0 0 0 3px #8a6414,0 0 12px rgba(242,193,78,.5),0 4px 8px rgba(0,0,0,.45);animation:sideLogo 8s ease-in-out infinite}",
    "@keyframes sideLogo{0%,100%{transform:rotateY(-10deg) rotateZ(-2deg)}50%{transform:rotateY(10deg) rotateZ(2deg)}}",
    "html[data-side-mini] .emr-side .head .logo3d{width:36px;height:36px}",
    ".emr-side .head b{display:block;font-size:.92rem;font-weight:700;color:#fff;letter-spacing:.01em} .emr-side .head small{display:block;font-size:.64rem;color:rgba(207,224,214,.6);letter-spacing:.08em;text-transform:uppercase;margin-top:1px}",
    ".emr-side .find{padding:10px 12px 4px} .emr-side .find input{width:100%;box-sizing:border-box;font-family:inherit;font-size:.78rem;color:#fff;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.1);border-radius:6px;padding:6px 9px;outline:none} .emr-side .find input::placeholder{color:rgba(207,224,214,.5)} .emr-side .find input:focus{border-color:rgba(255,214,120,.6);background:rgba(255,255,255,.1)}",
    ".emr-side .scroll{flex:1;overflow-y:auto;padding:2px 8px 8px;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.18) transparent}",
    ".emr-side .grp{font-size:.6rem;font-weight:700;letter-spacing:.11em;text-transform:uppercase;color:rgba(207,224,214,.45);margin:10px 8px 2px}",
    ".emr-side .it{display:flex;align-items:center;gap:9px;width:100%;border:none;background:transparent;color:#cfe0d6;font-family:inherit;font-size:.8rem;font-weight:500;line-height:1.2;text-align:left;padding:4px 8px;margin:0;border-radius:6px;cursor:pointer;position:relative;transition:background .12s,color .12s}",
    ".emr-side .it .tile{width:22px;height:22px;flex:none;border-radius:6px;display:flex;align-items:center;justify-content:center;background:linear-gradient(160deg,var(--c1),var(--c2));box-shadow:0 1px 2px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.35),inset 0 -1px 0 rgba(0,0,0,.2)}",
    ".emr-side .it .tile svg{width:13px;height:13px;fill:none;stroke:#fff;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}",
    ".emr-side .it .txt{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".emr-side .it:hover{background:rgba(255,255,255,.07);color:#fff}",
    ".emr-side .it:focus-visible{outline:2px solid #ffd678;outline-offset:-2px}",
    ".emr-side .it.active{background:rgba(255,255,255,.13);color:#fff;font-weight:600;box-shadow:inset 0 1px 0 rgba(255,255,255,.06)}",
    ".emr-side .it.active::before{content:'';position:absolute;left:-8px;top:5px;bottom:5px;width:3px;border-radius:0 3px 3px 0;background:#f2c14e}",
    ".emr-side .it[hidden]{display:none}",
    ".emr-side .badge{min-width:16px;padding:0 5px;border-radius:8px;background:#e0942a;color:#fff;font-size:.64rem;line-height:16px;text-align:center}",
    ".emr-side .foot{padding:6px 8px;border-top:1px solid rgba(255,255,255,.07)}",
    ".emr-side .foot .it{font-size:.74rem;color:rgba(207,224,214,.7)} .emr-side .foot .tile{--c1:#2f5a46;--c2:#1f4233}",
    "html[data-side-mini] .emr-side{width:60px} html[data-side-mini] .emr-side .txt,html[data-side-mini] .emr-side .grp,html[data-side-mini] .emr-side .head div,html[data-side-mini] .emr-side .badge,html[data-side-mini] .emr-side .find{display:none}",
    "html[data-side-mini] .emr-side .it{justify-content:center;padding:7px 0} html[data-side-mini] .emr-side .grp+.it{margin-top:8px} html[data-side-mini] .emr-side .head{justify-content:center;padding:13px 0}",
    "html[data-side-mini] .emr-side .foot .tile svg{transform:scaleX(-1)}",
    "html:not([data-erp-rail]) .emr-side,.emr-menu-btn,.emr-side-back{display:none}",
    "html[data-erp-rail] body{padding-left:236px;transition:padding .2s} html[data-erp-rail][data-side-mini] body{padding-left:60px}",
    "html[data-erp-rail]:not([data-reviewer]) #appRoot>nav.tabs{display:none!important}",
    "html[data-reviewer] .emr-side,html[data-reviewer] .emr-menu-btn{display:none!important} html[data-reviewer] body{padding-left:0!important}",
    /* app shell: page fills the space beside the menu, with a top bar joined to it */
    "html[data-erp-rail]:not([data-reviewer]) #appRoot.app{max-width:none;margin:0;padding:0 28px 60px}",
    "html[data-erp-rail]:not([data-reviewer]) #appRoot>.topbar{position:sticky;top:0;z-index:40;margin:0 -28px 18px;padding:0 28px;min-height:61px;background:var(--surface);border-bottom:1px solid var(--border);box-shadow:0 2px 8px rgba(20,40,30,.05);flex-wrap:nowrap}",
    "html[data-erp-rail]:not([data-reviewer]) #appRoot>.topbar .logo-badge,html[data-erp-rail]:not([data-reviewer]) #appRoot>.topbar .sub,html[data-erp-rail]:not([data-reviewer]) #appRoot>.topbar h1{display:none}",
    ".emr-crumb{display:none} html[data-erp-rail]:not([data-reviewer]) .emr-crumb{display:flex;align-items:center;gap:8px;font-size:.8rem;color:var(--muted);white-space:nowrap;overflow:hidden}",
    ".emr-crumb b{font-size:1.05rem;color:var(--ink);font-weight:700} .emr-crumb .sep{opacity:.5}",
    "html[data-erp-rail]:not([data-reviewer]) #appRoot>.fy-bar{margin-top:0}",
    "html[data-erp-rail] #dashboardContent .chart-svg{max-height:380px}",
    "@media (max-width:900px){html[data-erp-rail]:not([data-reviewer]) #appRoot.app{padding:0 14px 60px} html[data-erp-rail]:not([data-reviewer]) #appRoot>.topbar{position:relative;margin:0 -14px 14px;padding:8px 14px;flex-wrap:wrap;min-height:0} .emr-crumb .grp-n,.emr-crumb .sep{display:none}}",
    "@media (max-width:900px){",
    " html[data-erp-rail] body,html[data-erp-rail][data-side-mini] body{padding-left:0;padding-bottom:64px}",
    " .emr-side,html[data-side-mini] .emr-side{width:260px;transform:translateX(-105%)} html[data-side-open] .emr-side{transform:none}",
    " html[data-side-mini] .emr-side .txt,html[data-side-mini] .emr-side .grp,html[data-side-mini] .emr-side .head div,html[data-side-mini] .emr-side .find{display:revert} html[data-side-mini] .emr-side .it{justify-content:flex-start;padding:7px 8px}",
    " .emr-side .it{padding:7px 8px;font-size:.86rem} .emr-side .foot{display:none}",
    " html[data-erp-rail] .emr-menu-btn{display:flex;position:fixed;left:12px;bottom:12px;z-index:59;align-items:center;gap:8px;border:none;border-radius:8px;padding:9px 14px 9px 11px;color:#fff;font:600 .84rem/1 'IBM Plex Sans',system-ui,sans-serif;cursor:pointer;background:#123527;box-shadow:0 2px 0 #071a12,0 8px 18px rgba(8,30,20,.35)}",
    " .emr-menu-btn svg{width:18px;height:18px;fill:none;stroke:#fff;stroke-width:2.2;stroke-linecap:round}",
    " html[data-side-open] .emr-side-back{display:block;position:fixed;inset:0;z-index:58;background:rgba(5,20,12,.45)}",
    "}",
    "@media (prefers-reduced-motion:reduce){.emr-side .it,.emr-side{transition:none}}"
  ].join("\n");

  var I = {
    home: '<path d="M4 20V10l8-6 8 6v10"/><path d="M9 20v-6h6v6"/>',
    sales: '<path d="M4 19h16"/><path d="M6 16l4-5 3 3 5-7"/><path d="M15 7h3v3"/>',
    receipts: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
    purchases: '<path d="M3 4h2l2.5 11h10L20 8H7"/><circle cx="9" cy="19" r="1.4"/><circle cx="17" cy="19" r="1.4"/>',
    payments: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18M7 15h3"/>',
    expenses: '<circle cx="12" cy="12" r="8"/><path d="M9 9h6M9 12h6M12 12l-3 4"/>',
    cashbook: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/>',
    attendance: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 11l2 2 4-4"/>',
    production: '<path d="M3 20V10l5 3V10l5 3V6l8 4v10z"/><path d="M7 17h2M12 17h2M17 17h2"/>',
    batchbook: '<path d="M4 5h7v14H4zM13 5h7v14h-7z"/><path d="M6.5 9h2M15.5 9h2"/>',
    prodexp: '<path d="M12 3v18"/><path d="M16 7H10a2.5 2.5 0 0 0 0 5h4a2.5 2.5 0 0 1 0 5H8"/>',
    officers: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/><path d="M12 13l1 3-1 1-1-1z"/>',
    audit: '<path d="M12 4v16M5 8h14"/><path d="M5 8l-2.5 6a3 3 0 0 0 5 0zM19 8l-2.5 6a3 3 0 0 0 5 0z"/>',
    ledger: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 7h6M9 11h6M9 15h4"/>',
    review: '<path d="M9 11l2 2 4-4"/><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    collapse: '<path d="M15 6l-6 6 6 6"/>'
  };
  // [group, [tab key | "erp:<module>", label, icon, colour from, colour to]]
  var SIDE_MENU = [
    ["Overview", [["dashboard", "Dashboard", "home", "#34b27b", "#1b7048"]]],
    ["Sales & money", [
      ["sales", "Sales", "sales", "#4a90d9", "#235d97"],
      ["receipts", "Receipts", "receipts", "#2fb3c9", "#16768a"],
      ["purchases", "Purchases", "purchases", "#e2a04a", "#a7661c"],
      ["payments", "Payments", "payments", "#7d7fe0", "#4346a6"],
      ["expenses", "Expenses", "expenses", "#e0607e", "#a42e4e"],
      ["cashbook", "Cash Book", "cashbook", "#6b6fd6", "#3a3d9c"],
      ["ledger", "Ledger", "ledger", "#3fae85", "#1e6d50"],
      ["audit", "Balance Reconciliation", "audit", "#d4587a", "#952f4f"]
    ]],
    ["Production & people", [
      ["production", "Production", "production", "#2bb3a6", "#137a70"],
      ["batchbook", "Production Expenses", "prodexp", "#35a89e", "#1a6e66"],
      ["bbapp", "Batch Book", "batchbook", "#3fc0b0", "#178074"],
      ["attendance", "Attendance", "attendance", "#26a29a", "#11665f"],
      ["projections", "Officer Performance", "officers", "#9a7ce0", "#5d3fa6"]
    ]],
    ["Operations", MODULES.map(function (m, i) {
      var c = [["#4a90d9", "#235d97"], ["#e2a04a", "#a7661c"], ["#f2c230", "#b9820c"], ["#2bb3a6", "#137a70"]][i] || ["#888", "#555"];
      return ["erp:" + m.key, m.label, null, c[0], c[1], m.icon];
    })],
    ["Marketing", [["erp:marketing", "Brochures", null, "#e0609a", "#a3306a", MARKETING_ICON]]],
    ["Admin", [
      ["review", "Manager Review", "review", "#e9a23b", "#a8650f"],
      ["settings", "Settings", "settings", "#7d8ba0", "#46546a"]
    ]]
  ];

  function syncSide() {
    var key = state.module ? "erp:" + state.module : null;
    if (!key) { var t = document.querySelector("#appRoot nav.tabs .tab-btn.active"); key = t ? t.getAttribute("data-tab") : "dashboard"; }
    document.querySelectorAll(".emr-side [data-go]").forEach(function (b) {
      var on = b.getAttribute("data-go") === key;
      if (on && !b.classList.contains("active") && b.scrollIntoView) b.scrollIntoView({ block: "nearest" });
      b.classList.toggle("active", on);
    });
    var src = document.getElementById("rvBadge"), dst = document.getElementById("emrSideRvBadge");
    if (src && dst) { dst.hidden = src.hidden || !src.textContent.trim(); dst.textContent = src.textContent; }
    var cur = document.querySelector(".emr-side [data-go].active .txt"), lbl = document.getElementById("emrMenuLabel");
    var crumb = document.getElementById("emrCrumb"), act = document.querySelector(".emr-side [data-go].active");
    if (crumb && act) {
      var g = act.previousElementSibling; while (g && !g.classList.contains("grp")) g = g.previousElementSibling;
      crumb.innerHTML = '<span class="grp-n">' + esc(g ? g.textContent : "") + '</span><span class="sep">›</span><b>' + esc(act.querySelector(".txt").textContent) + "</b>";
    }
    if (lbl) lbl.textContent = cur ? cur.textContent : "Menu";
  }

  function buildSide(app) {
    var logo = document.querySelector(".logo-badge");
    var side = document.createElement("nav");
    side.className = "emr-side"; side.setAttribute("aria-label", "Main menu");
    var html = '<div class="head">' + '<span class="logo3d"><img src="emr-logo-3d.png" alt=""></span>' + "<div><b>EMR Groups</b><small>Business suite</small></div></div>" +
      '<div class="find"><input type="search" id="emrSideFind" placeholder="Find a page…" aria-label="Find a page"></div><div class="scroll">';
    SIDE_MENU.forEach(function (g) {
      html += '<div class="grp">' + esc(g[0]) + "</div>";
      g[1].forEach(function (it) {
        var icon = it[5] || I[it[2]];
        html += '<button type="button" class="it" data-go="' + it[0] + '" title="' + esc(it[1]) + '" style="--c1:' + it[3] + ";--c2:" + it[4] + '"><span class="tile">' + svg(icon) + '</span><span class="txt">' + esc(it[1]) + "</span>" +
          (it[0] === "review" ? '<span class="badge" id="emrSideRvBadge" hidden></span>' : "") + "</button>";
      });
    });
    html += '</div><div class="foot"><button type="button" class="it" data-side="mini" title="Collapse or expand the menu"><span class="tile">' + svg(I.collapse) + '</span><span class="txt">Collapse menu</span></button></div>';
    side.innerHTML = html;
    app.appendChild(side);

    var find = document.getElementById("emrSideFind");
    if (find) find.addEventListener("input", function () {
      var q = find.value.trim().toLowerCase();
      side.querySelectorAll(".scroll .grp").forEach(function (g) {
        var any = false, n = g.nextElementSibling;
        while (n && !n.classList.contains("grp")) { var hit = !q || n.textContent.toLowerCase().indexOf(q) >= 0; n.hidden = !hit; any = any || hit; n = n.nextElementSibling; }
        g.hidden = !any;
      });
    });
    var brand = app.querySelector(".topbar .brand-row");
    if (brand) { var cr = document.createElement("div"); cr.className = "emr-crumb"; cr.id = "emrCrumb"; brand.appendChild(cr); }
    var back = document.createElement("div"); back.className = "emr-side-back"; app.appendChild(back);
    var mb = document.createElement("button"); mb.type = "button"; mb.className = "emr-menu-btn";
    mb.innerHTML = svg(I.menu) + '<span id="emrMenuLabel">Menu</span>';
    app.appendChild(mb);
    function setOpen(on) { if (on) document.documentElement.setAttribute("data-side-open", ""); else document.documentElement.removeAttribute("data-side-open"); }
    mb.addEventListener("click", function () { setOpen(true); });
    back.addEventListener("click", function () { setOpen(false); });

    try { if (localStorage.getItem("emrSideMini") === "1") document.documentElement.setAttribute("data-side-mini", ""); } catch (e) {}
    side.addEventListener("click", function (e) {
      if (e.target.closest("[data-side=mini]")) {
        var on = !document.documentElement.hasAttribute("data-side-mini");
        if (on) document.documentElement.setAttribute("data-side-mini", ""); else document.documentElement.removeAttribute("data-side-mini");
        try { localStorage.setItem("emrSideMini", on ? "1" : "0"); } catch (e2) {}
        return;
      }
      var b = e.target.closest("[data-go]"); if (!b) return;
      var go = b.getAttribute("data-go");
      if (go.indexOf("erp:") === 0) openModule(go.slice(4), true);
      else {
        openModule(null, true);
        var t = document.querySelector('#appRoot nav.tabs .tab-btn[data-tab="' + go + '"]');
        if (t) t.click();
        window.scrollTo({ top: 0 });
      }
      setOpen(false);
      syncSide();
    });
    var tabs = app.querySelector("nav.tabs");
    if (tabs && window.MutationObserver) new MutationObserver(syncSide).observe(tabs, { attributes: true, subtree: true, childList: true, characterData: true, attributeFilter: ["class", "hidden"] });
    syncSide();
  }

  var HOME_ICON = '<path d="M4 20V10l8-6 8 6v10"/><path d="M9 20v-6h6v6"/>';
  function svg(path) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + path + "</svg>"; }

  function buildShell() {
    var st = document.createElement("style"); st.textContent = CSS + "\n" + SIDE_CSS + "\n" + FONT_CSS; loadFont(); document.head.appendChild(st);
    var app = document.getElementById("appRoot"); if (!app) return false;

    buildSide(app);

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
    if (!mod) {
      document.documentElement.removeAttribute("data-erp");
      state.module = null;
      syncSide();
      if (push && /^#erp-/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
      return;
    }
    if (state.module !== mod.key) { state.module = mod.key; state.register = mod.registers ? mod.registers[0].key : null; state.editing = null; state.search = ""; }
    document.documentElement.setAttribute("data-erp", mod.key);
    syncSide();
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
    if (mod.custom) { root.innerHTML = mod.custom(); if (mod.wire) mod.wire(root); return; }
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

  // ---------- Marketing: brochures to view, download and share ----------
  function renderMarketing() {
    return '<div class="erp-head"><div class="ico" style="background:' + PAGES.marketing.color + '">' + svg(MARKETING_ICON) + '</div>' +
      '<div class="grow"><h2>Marketing</h2><div class="muted">Brochures to show, download, print or send to dealers and customers.</div></div></div>' +
      '<div class="mk-grid">' + BROCHURES.map(function (b, i) {
        return '<div class="card mk-card"><div class="mk-stage"><div class="mk-poster" data-mk="view" data-i="' + i + '" role="button" tabindex="0" aria-label="View ' + esc(b.title) + '"><img src="' + esc(b.file) + '" alt="' + esc(b.title) + '" loading="lazy"></div></div>' +
          '<div class="mk-body"><h3>' + esc(b.title) + '</h3><div class="muted">' + esc(b.sub) + '</div><ul>' + b.lines.map(function (l) { return "<li>" + esc(l) + "</li>"; }).join("") + "</ul>" +
          '<div class="mk-btns"><a class="btn btn-primary" href="' + esc(b.file) + '" download="' + esc(b.title.replace(/\s+/g, "_")) + '.jpg">Download image</a>' +
          '<button type="button" class="btn btn-ghost" data-mk="pdf" data-i="' + i + '">Download PDF</button>' +
          (navigator.share ? '<button type="button" class="btn btn-ghost" data-mk="share" data-i="' + i + '">Share</button>' : "") +
          '<button type="button" class="btn btn-ghost" data-mk="view" data-i="' + i + '">View full size</button></div></div></div>';
      }).join("") + "</div>" +
      '<p class="muted" style="font-size:.8rem">To add another brochure, send the file to Claude and it will appear here.</p>';
  }
  function wireMarketing(root) {
    root.querySelectorAll(".mk-poster").forEach(tilt3d);
    root.addEventListener("click", function (e) {
      var b = e.target.closest("[data-mk]"); if (!b || !root.contains(b)) return;
      var br = BROCHURES[+b.getAttribute("data-i")], act = b.getAttribute("data-mk");
      if (act === "view") {
        var lb = document.createElement("div"); lb.className = "emr-lightbox";
        lb.innerHTML = '<img src="' + esc(br.file) + '" alt="">';
        lb.addEventListener("click", function () { lb.remove(); });
        document.body.appendChild(lb);
      } else if (act === "pdf") {
        var img = new Image();
        img.onload = function () {
          var J = window.jspdf && window.jspdf.jsPDF;
          if (!J) { window.open(br.file, "_blank"); return; }
          var w = 210, h = w * img.naturalHeight / img.naturalWidth;
          var pdf = new J({ unit: "mm", format: [w, h] });
          pdf.addImage(img, "JPEG", 0, 0, w, h);
          pdf.save(br.title.replace(/\s+/g, "_") + ".pdf");
        };
        img.src = br.file;
      } else if (act === "share") {
        fetch(br.file).then(function (r) { return r.blob(); }).then(function (blob) {
          var f = new File([blob], br.title.replace(/\s+/g, "_") + ".jpg", { type: "image/jpeg" });
          var data = { title: br.title, text: br.title + " · EMR Groups" };
          if (navigator.canShare && navigator.canShare({ files: [f] })) data.files = [f];
          return navigator.share(data);
        }).catch(function () {});
      }
    });
  }
  function tilt3d(el) {
    function mv(e) {
      var r = el.getBoundingClientRect(), pt = e.touches ? e.touches[0] : e;
      var x = (pt.clientX - r.left) / r.width - 0.5, y = (pt.clientY - r.top) / r.height - 0.5;
      el.style.transform = "rotateY(" + (x * 20).toFixed(1) + "deg) rotateX(" + (-y * 16).toFixed(1) + "deg) scale(1.03)";
    }
    function out() { el.style.transform = ""; }
    el.addEventListener("mousemove", mv); el.addEventListener("mouseleave", out);
    el.addEventListener("touchmove", mv, { passive: true }); el.addEventListener("touchend", out);
  }

  // ---------- Dashboard: animated 3D command centre ----------
  var MAGIC_CSS = [
    ".mk-grid{display:grid;gap:18px} .mk-card{display:grid;grid-template-columns:minmax(200px,300px) 1fr;gap:26px;align-items:center}",
    ".mk-stage{perspective:900px;display:flex;justify-content:center;padding:6px 0}",
    ".mk-poster{width:100%;max-width:270px;border-radius:10px;cursor:zoom-in;transform:rotateY(-14deg) rotateX(4deg);transition:transform .25s ease-out;box-shadow:16px 20px 34px rgba(10,40,20,.3);position:relative}",
    ".mk-poster img{display:block;width:100%;border-radius:10px} .mk-poster::after{content:'';position:absolute;inset:0;border-radius:10px;pointer-events:none;background:linear-gradient(115deg,rgba(255,255,255,.35),rgba(255,255,255,0) 40%)}",
    ".mk-body h3{margin:0 0 3px;font-size:1.1rem} .mk-body ul{margin:10px 0 14px;padding-left:18px;font-size:.85rem;color:var(--ink-2);line-height:1.7} .mk-btns{display:flex;gap:8px;flex-wrap:wrap} .mk-btns a.btn{text-decoration:none}",
    "@media (max-width:640px){.mk-card{grid-template-columns:1fr} .mk-poster{max-width:220px}}",
    ".emr-lightbox{position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.82);display:flex;align-items:center;justify-content:center;padding:16px;cursor:zoom-out} .emr-lightbox img{max-width:100%;max-height:100%;border-radius:10px}",

    ".mg-hero{position:relative;overflow:hidden;border-radius:16px;margin-bottom:18px;padding:22px 24px 24px;color:#eaf6ef;background:linear-gradient(135deg,#0b2a1d 0%,#14452f 45%,#0f3a4a 100%);box-shadow:0 18px 40px rgba(8,30,20,.28);isolation:isolate}",
    ".mg-hero .aur{position:absolute;border-radius:50%;filter:blur(40px);opacity:.55;z-index:-1;animation:mgFloat 14s ease-in-out infinite alternate}",
    ".mg-hero .a1{width:340px;height:340px;left:-80px;top:-140px;background:#2fbf7f} .mg-hero .a2{width:300px;height:300px;right:-60px;top:-120px;background:#2a7fd0;animation-delay:-5s} .mg-hero .a3{width:260px;height:260px;left:40%;bottom:-170px;background:#f2c14e;opacity:.35;animation-delay:-9s}",
    "@keyframes mgFloat{0%{transform:translate(0,0) scale(1)}50%{transform:translate(40px,25px) scale(1.12)}100%{transform:translate(-30px,10px) scale(.95)}}",
    ".mg-hero .floor{position:absolute;left:-50%;right:-50%;bottom:-40%;height:85%;z-index:-1;transform:perspective(420px) rotateX(62deg);background-image:linear-gradient(rgba(140,255,200,.18) 1px,transparent 1px),linear-gradient(90deg,rgba(140,255,200,.18) 1px,transparent 1px);background-size:44px 44px;animation:mgGrid 3.5s linear infinite;mask-image:linear-gradient(to top,#000 10%,transparent 85%);-webkit-mask-image:linear-gradient(to top,#000 10%,transparent 85%)}",
    "@keyframes mgGrid{to{background-position:0 44px}}",
    ".mg-hero .dots i{position:absolute;width:3px;height:3px;border-radius:50%;background:#bfffe0;box-shadow:0 0 8px #bfffe0;opacity:0;z-index:-1;animation:mgRise 7s linear infinite}",
    "@keyframes mgRise{0%{transform:translateY(0);opacity:0}15%{opacity:.9}100%{transform:translateY(-220px);opacity:0}}",
    ".mg-waves{position:absolute;left:0;right:0;bottom:0;height:150px;z-index:-1;pointer-events:none;overflow:hidden}",
    ".mg-waves svg{position:absolute;bottom:0;left:0;width:200%;height:100%}",
    ".mg-waves .w1{animation:mgWave 9s linear infinite;opacity:.8} .mg-waves .w2{animation:mgWave 13s linear infinite reverse;opacity:.65;bottom:-6px} .mg-waves .w3{animation:mgWave 18s linear infinite;opacity:.55;bottom:-12px}",
    "@keyframes mgWave{from{transform:translateX(0)}to{transform:translateX(-50%)}}",
    ".mg-top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;padding-right:150px;min-height:92px}",
    ".mg-logo{position:absolute;right:30px;top:16px;width:104px;height:104px;perspective:600px;z-index:1;cursor:pointer}",
    ".mg-logo .spin{position:relative;width:100%;height:100%;transform-style:preserve-3d;animation:mgLogoFloat 8s ease-in-out infinite}",
    ".mg-logo img{width:100%;height:100%;display:block;border-radius:50%;box-shadow:0 0 0 3px #e8b84a,0 0 0 5px #8a6414,0 0 0 6px rgba(255,230,160,.6),0 0 26px rgba(242,193,78,.6),0 18px 24px rgba(0,0,0,.45);backface-visibility:hidden}",
    ".mg-logo .spin::after{content:'';position:absolute;inset:0;border-radius:50%;background:radial-gradient(circle at 30% 25%,rgba(255,255,255,.35),rgba(255,255,255,0) 45%);pointer-events:none}",
    ".mg-logo .shine{position:absolute;inset:0;border-radius:50%;pointer-events:none;background:linear-gradient(115deg,transparent 35%,rgba(255,255,255,.55) 50%,transparent 65%);background-size:250% 100%;mix-blend-mode:overlay;animation:mgShine 4.5s ease-in-out infinite}",
    ".mg-logo .shadow{position:absolute;left:22%;right:22%;bottom:-14px;height:10px;border-radius:50%;background:rgba(0,0,0,.45);filter:blur(5px);animation:mgShadow 8s ease-in-out infinite}",
    ".mg-logo:hover .spin{animation:mgLogoSpin 1.2s cubic-bezier(.3,.7,.3,1)}",
    "@keyframes mgLogoFloat{0%,100%{transform:translateY(0) rotateY(-10deg) rotateZ(-2deg)}50%{transform:translateY(-6px) rotateY(10deg) rotateZ(2deg)}}",
    "@keyframes mgLogoSpin{from{transform:rotateY(0)}to{transform:rotateY(360deg)}}",
    "@keyframes mgShadow{0%,100%{transform:scaleX(1);opacity:.55}50%{transform:scaleX(.75);opacity:.3}}",
    "@keyframes mgShine{0%,60%{background-position:150% 0}100%{background-position:-50% 0}}",
    "@media (max-width:900px){.mg-top{padding-right:92px;min-height:80px} .mg-logo{width:70px;height:70px;right:16px;top:16px}}",
    ".mg-top h2{margin:0;font-size:1.45rem;letter-spacing:-.01em;color:#fff;text-shadow:0 2px 12px rgba(0,0,0,.35)} .mg-top .sub{font-size:.82rem;color:rgba(234,246,239,.75);margin-top:3px}",
    ".mg-live{display:inline-flex;align-items:center;gap:6px;font-size:.7rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;padding:5px 10px;border-radius:999px;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.18)} .mg-live b{width:7px;height:7px;border-radius:50%;background:#4ef0a0;box-shadow:0 0 0 0 rgba(78,240,160,.7);animation:mgPulse 1.8s infinite}",
    "@keyframes mgPulse{70%{box-shadow:0 0 0 9px rgba(78,240,160,0)}100%{box-shadow:0 0 0 0 rgba(78,240,160,0)}}",
    ".mg-stage{perspective:1100px;margin-top:20px} .mg-cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;transform-style:preserve-3d;transition:transform .2s ease-out}",
    ".mg-card{position:relative;border-radius:14px;padding:14px 16px 15px;background:linear-gradient(150deg,rgba(255,255,255,.16),rgba(255,255,255,.05));border:1px solid rgba(255,255,255,.2);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:0 14px 28px rgba(0,0,0,.28),inset 0 1px 0 rgba(255,255,255,.25);transform:translateZ(0);animation:mgIn .8s cubic-bezier(.2,.8,.3,1) both;transition:transform .25s}",
    ".mg-card:nth-child(2){animation-delay:.08s}.mg-card:nth-child(3){animation-delay:.16s}.mg-card:nth-child(4){animation-delay:.24s}",
    ".mg-card:hover{transform:translateZ(30px) translateY(-4px)}",
    "@keyframes mgIn{from{opacity:0;transform:translateY(24px) rotateX(-25deg)}to{opacity:1;transform:none}}",
    ".mg-card .l{font-size:.66rem;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:rgba(234,246,239,.7)} .mg-card .v{font-size:1.45rem;font-weight:700;color:#fff;margin-top:6px;font-variant-numeric:tabular-nums;text-shadow:0 2px 10px rgba(0,0,0,.3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".mg-card .glow{position:absolute;left:14px;right:14px;bottom:0;height:2px;border-radius:2px;background:linear-gradient(90deg,transparent,var(--g),transparent);opacity:.9}",
    ".mg-card.ring{display:flex;align-items:center;gap:12px} .mg-card.ring svg{width:58px;height:58px;flex:none;transform:rotate(-90deg)} .mg-card.ring circle{fill:none;stroke-width:7} .mg-card.ring .bg{stroke:rgba(255,255,255,.15)} .mg-card.ring .fg{stroke:url(#mgRingGrad);stroke-linecap:round;transition:stroke-dashoffset 1.4s cubic-bezier(.2,.8,.3,1)}",
    ".mg-launch{display:flex;gap:10px;flex-wrap:wrap;margin-top:18px}",
    ".mg-launch button{display:flex;align-items:center;gap:8px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#eaf6ef;border-radius:10px;padding:7px 12px 7px 7px;font:600 .8rem 'IBM Plex Sans',system-ui,sans-serif;cursor:pointer;transition:transform .2s,background .2s}",
    ".mg-launch button:hover{transform:translateY(-3px);background:rgba(255,255,255,.16)}",
    ".mg-launch .t{width:24px;height:24px;border-radius:6px;display:flex;align-items:center;justify-content:center;background:linear-gradient(160deg,var(--c1),var(--c2));box-shadow:0 2px 4px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.35)} .mg-launch svg{width:14px;height:14px;fill:none;stroke:#fff;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}",
    "@media (max-width:900px){.mg-hero{padding:18px 16px 18px} .mg-cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px} .mg-card{padding:12px} .mg-card .v{font-size:1.1rem} .mg-card.ring{gap:8px} .mg-card.ring svg{width:40px;height:40px} .mg-card .l{font-size:.6rem;letter-spacing:.06em}}",
    /* the dashboard below the hero: 3D entrance and hover depth */
    "#dashboardContent{perspective:1400px}",
    "#dashboardContent .kpi{transition:transform .25s,box-shadow .25s;transform-style:preserve-3d}",
    "#dashboardContent .kpi:hover{transform:translateY(-4px) rotateX(6deg);box-shadow:0 16px 28px rgba(20,40,30,.16)}",
    "#dashboardContent .card{transition:transform .3s,box-shadow .3s} #dashboardContent .card:hover{transform:translateY(-3px);box-shadow:0 18px 36px rgba(20,40,30,.14)}",
    "#dashboardContent.mg-anim .kpi,#dashboardContent.mg-anim .card{animation:mgIn .7s cubic-bezier(.2,.8,.3,1) both}",
    "#dashboardContent.mg-anim .kpi:nth-child(2){animation-delay:.05s}#dashboardContent.mg-anim .kpi:nth-child(3){animation-delay:.1s}#dashboardContent.mg-anim .kpi:nth-child(4){animation-delay:.15s}#dashboardContent.mg-anim .kpi:nth-child(5){animation-delay:.2s}#dashboardContent.mg-anim .kpi:nth-child(6){animation-delay:.25s}#dashboardContent.mg-anim .kpi:nth-child(7){animation-delay:.3s}#dashboardContent.mg-anim .kpi:nth-child(8){animation-delay:.35s}",
    "#dashboardContent.mg-anim .card{animation-delay:.3s}",
    "#dashboardContent.mg-anim svg rect[rx='3']{transform-box:fill-box;transform-origin:50% 100%;animation:mgBarY 1s cubic-bezier(.2,.8,.3,1) .35s both}",
    "#dashboardContent.mg-anim svg rect[rx='4']{transform-box:fill-box;transform-origin:0 50%;animation:mgBarX 1s cubic-bezier(.2,.8,.3,1) .45s both}",
    "@keyframes mgBarY{from{transform:scaleY(0)}} @keyframes mgBarX{from{transform:scaleX(0)}}",
    "#dashboardContent.mg-anim svg polyline{stroke-dasharray:1;stroke-dashoffset:1;animation:mgDraw 1.6s ease .6s forwards}",
    "@keyframes mgDraw{to{stroke-dashoffset:0}}",
    "@media (prefers-reduced-motion:reduce){.mg-hero *,#dashboardContent *{animation:none!important}}"
  ].join("\n");

  function parseMoney(t) {
    var neg = /-/.test(t), n = Number(String(t).replace(/[^\d.]/g, ""));
    return isNaN(n) ? null : (neg ? -n : n);
  }
  function countTo(el, to, fmt) {
    var from = Number(el.getAttribute("data-v")) || 0;
    el.setAttribute("data-v", to);
    if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) { el.textContent = fmt(to); return; }
    var t0 = performance.now(), dur = 1300;
    (function step(t) {
      var k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(from + (to - from) * e);
      if (k < 1) requestAnimationFrame(step);
    })(t0);
  }
  function greeting() { var h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; }

  function buildMagic() {
    var panel = document.getElementById("panel-dashboard"), content = document.getElementById("dashboardContent");
    if (!panel || !content || document.getElementById("mgHero")) return;
    var st = document.createElement("style"); st.textContent = MAGIC_CSS; document.head.appendChild(st);
    var dots = ""; for (var i = 0; i < 14; i++) dots += '<i style="left:' + (5 + Math.random() * 90).toFixed(1) + "%;bottom:" + (Math.random() * 30).toFixed(1) + "%;animation-delay:-" + (Math.random() * 7).toFixed(2) + 's"></i>';
    var launch = MODULES.map(function (m, i) { var c = [["#4a90d9", "#235d97"], ["#e2a04a", "#a7661c"], ["#f2c230", "#b9820c"], ["#2bb3a6", "#137a70"]][i]; return [m.key, m.label, m.icon, c[0], c[1]]; })
      .concat([["marketing", "Brochures", MARKETING_ICON, "#e0609a", "#a3306a"]]);
    var hero = document.createElement("div");
    hero.className = "mg-hero"; hero.id = "mgHero";
    hero.innerHTML = '<span class="aur a1"></span><span class="aur a2"></span><span class="aur a3"></span><div class="floor"></div><div class="dots">' + dots + "</div>" +
      '<div class="mg-waves">' + [["w1", "rgba(78,240,160,.45)"], ["w2", "rgba(111,184,255,.4)"], ["w3", "rgba(242,193,78,.35)"]].map(function (w) {
        return '<svg class="' + w[0] + '" viewBox="0 0 2400 120" preserveAspectRatio="none"><path fill="' + w[1] + '" d="M0 70 C200 30 400 110 600 70 S1000 30 1200 70 S1600 110 1800 70 S2200 30 2400 70 V120 H0Z"/></svg>';
      }).join("") + "</div>" +
      '<div class="mg-logo" title="EMR Groups · since 1970"><div class="spin"><img src="emr-logo-3d.png" alt="EMR Groups logo"></div><span class="shine"></span><span class="shadow"></span></div>' +
      '<div class="mg-top"><div><h2 id="mgGreet">' + greeting() + '</h2><div class="sub" id="mgSub"></div></div><span class="mg-live"><b></b>Live data</span></div>' +
      '<div class="mg-stage"><div class="mg-cards" id="mgCards">' +
      '<div class="mg-card" style="--g:#4ef0a0"><div class="l">Total sales</div><div class="v" id="mgSales">–</div><span class="glow"></span></div>' +
      '<div class="mg-card" style="--g:#6fb8ff"><div class="l">Collected</div><div class="v" id="mgColl">–</div><span class="glow"></span></div>' +
      '<div class="mg-card" style="--g:#ff8a9e"><div class="l">Outstanding</div><div class="v" id="mgOut">–</div><span class="glow"></span></div>' +
      '<div class="mg-card ring" style="--g:#f2c14e"><svg viewBox="0 0 64 64"><defs><linearGradient id="mgRingGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4ef0a0"/><stop offset="1" stop-color="#f2c14e"/></linearGradient></defs><circle class="bg" cx="32" cy="32" r="26"/><circle class="fg" id="mgRing" cx="32" cy="32" r="26" stroke-dasharray="163.4" stroke-dashoffset="163.4"/></svg><div><div class="l">Collection ratio</div><div class="v" id="mgRatio">–</div></div><span class="glow"></span></div>' +
      '</div></div><div class="mg-launch">' + launch.map(function (l) { return '<button type="button" data-mg-go="' + l[0] + '" style="--c1:' + l[3] + ";--c2:" + l[4] + '"><span class="t">' + svg(l[2]) + "</span>" + esc(l[1]) + "</button>"; }).join("") + "</div>";
    panel.insertBefore(hero, content);
    var d = new Date();
    document.getElementById("mgSub").textContent = "EMR Groups command centre · " + d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    hero.addEventListener("click", function (e) { var b = e.target.closest("[data-mg-go]"); if (b) openModule(b.getAttribute("data-mg-go"), true); });

    // parallax: the glass cards lean toward the pointer
    var cards = document.getElementById("mgCards");
    hero.addEventListener("mousemove", function (e) {
      var r = hero.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      cards.style.transform = "rotateY(" + (x * 10).toFixed(2) + "deg) rotateX(" + (-y * 8).toFixed(2) + "deg)";
    });
    hero.addEventListener("mouseleave", function () { cards.style.transform = ""; });

    // mirror the dashboard's own numbers into the hero, counting up
    var lastSig = "";
    function sync() {
      var kp = content.querySelectorAll(".kpi");
      var get = function (i) { var v = kp[i] && kp[i].querySelector(".value"); return v ? v.textContent : ""; };
      var sig = get(0) + "|" + get(1) + "|" + get(2) + "|" + get(3);
      if (sig === lastSig) return; lastSig = sig;
      if (!kp.length) { ["mgSales", "mgColl", "mgOut", "mgRatio"].forEach(function (id) { document.getElementById(id).textContent = "–"; }); return; }
      [["mgSales", 0], ["mgColl", 1], ["mgOut", 2]].forEach(function (p) { var n = parseMoney(get(p[1])); if (n !== null) countTo(document.getElementById(p[0]), n, inr); });
      var ratio = parseMoney(get(3));
      if (ratio !== null) {
        countTo(document.getElementById("mgRatio"), ratio, function (v) { return v.toFixed(1) + "%"; });
        document.getElementById("mgRing").setAttribute("stroke-dashoffset", (163.4 * (1 - Math.max(0, Math.min(100, ratio)) / 100)).toFixed(1));
      }
    }
    // play the 3D entrance when the dashboard first fills and whenever it is reopened
    var played = false;
    function play() { content.querySelectorAll("svg polyline").forEach(function (pl) { pl.setAttribute("pathLength", "1"); }); content.classList.remove("mg-anim"); void content.offsetWidth; content.classList.add("mg-anim"); clearTimeout(play.t); play.t = setTimeout(function () { content.classList.remove("mg-anim"); }, 2600); }
    if (window.MutationObserver) new MutationObserver(function () {
      sync();
      if (!played && content.querySelector(".kpi")) { played = true; play(); }
    }).observe(content, { childList: true, subtree: true, characterData: true });
    document.addEventListener("click", function (e) {
      if (e.target.closest('[data-go="dashboard"], .tab-btn[data-tab="dashboard"]')) { setTimeout(function () { sync(); play(); }, 30); }
    });
    sync();
  }
  // ---------- typeface: larger, more stylish text across the tracker ----------
  var FONT_CSS = [
    "html[data-erp-rail]{font-size:17px} html[data-erp-rail][data-view='compact']{font-size:17px} html[data-erp-rail][data-view='normal']{font-size:18.5px}",
    "html[data-erp-rail] .app,html[data-erp-rail] .emr-side,html[data-erp-rail] .emr-menu-btn,html[data-erp-rail] .mg-hero,html[data-erp-rail] .mg-launch button,html[data-erp-rail] .emr-lightbox{font-family:'Poppins','IBM Plex Sans',system-ui,-apple-system,'Segoe UI',sans-serif!important}",
    "html[data-erp-rail] .app input,html[data-erp-rail] .app select,html[data-erp-rail] .app button,html[data-erp-rail] .app textarea{font-family:inherit}",
    "html[data-erp-rail] .card h2{font-size:1.12rem;font-weight:700;letter-spacing:-.01em}",
    /* display face for headings and big numbers */
    "html[data-erp-rail] .mg-top h2,html[data-erp-rail] .emr-crumb b,html[data-erp-rail] .card h2,html[data-erp-rail] .kpi .value,html[data-erp-rail] .mg-card .v,html[data-erp-rail] .emr-side .head b,html[data-erp-rail] .erp-head h2,html[data-erp-rail] .mk-body h3{font-family:'Righteous','Poppins',sans-serif!important;font-weight:400!important;letter-spacing:.01em!important}",
    "html[data-erp-rail] .kpi .label{font-size:.7rem;font-weight:600;letter-spacing:.06em}",
    "html[data-erp-rail] .kpi .value,html[data-erp-rail][data-view='compact'] .kpi .value{font-size:1.3rem;font-weight:800;letter-spacing:-.02em;white-space:nowrap}",
    "html[data-erp-rail] .kpi-row,html[data-erp-rail][data-view='compact'] .kpi-row{grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}",
    "html[data-erp-rail] table{font-size:.86rem} html[data-erp-rail] thead th{font-size:.7rem;font-weight:700}",
    "html[data-erp-rail] .emr-side .it{font-size:1.33rem;padding:11px 14px;gap:16px;border-radius:12px;margin:3px 0} html[data-erp-rail] .emr-side .it .tile{width:44px;height:44px;border-radius:11px} html[data-erp-rail] .emr-side .it .tile svg{width:24px;height:24px} html[data-erp-rail] .emr-side .scroll{padding:2px 12px 10px} html[data-erp-rail] .emr-side .it.active::before{left:-12px}",
    "html[data-erp-rail] .emr-side .grp{font-size:.9rem;margin:20px 14px 6px} html[data-erp-rail] .emr-side .head b{font-size:1.43rem} html[data-erp-rail] .emr-side .head small{font-size:.8rem} html[data-erp-rail] .emr-side .head{padding:18px 18px 16px;gap:14px} html[data-erp-rail] .emr-side .head .logo3d{width:60px;height:60px} html[data-erp-rail] .emr-side .find{padding:12px 14px 6px} html[data-erp-rail] .emr-side .find input{font-size:1.1rem;padding:10px 13px}",
    "@media (min-width:901px){html[data-erp-rail] .emr-side{width:406px} html[data-erp-rail] body{padding-left:406px} html[data-erp-rail][data-side-mini] .emr-side{width:90px} html[data-erp-rail][data-side-mini] body{padding-left:90px} html[data-erp-rail][data-side-mini] .emr-side .it{padding:7px 0}}",
    "html[data-erp-rail] .emr-side .foot .it{font-size:1.1rem}",
    "@media (max-width:900px){html[data-erp-rail] .emr-side{width:min(390px,92vw)}}",
    "html[data-erp-rail] .emr-crumb b{font-size:1.15rem;font-weight:800;letter-spacing:-.01em}",
    "html[data-erp-rail] .mg-top h2{font-size:1.7rem;font-weight:800;letter-spacing:-.02em} html[data-erp-rail] .mg-card .v{font-size:1.6rem;font-weight:800;letter-spacing:-.02em}",
    "html[data-erp-rail] .erp-head h2{font-size:1.4rem;font-weight:800;letter-spacing:-.02em}",
    "@media (max-width:900px){html[data-erp-rail] .mg-card .v{font-size:1.15rem} html[data-erp-rail] .mg-top h2{font-size:1.4rem}}"
  ].join("\n");
  function loadFont() {
    if (document.getElementById("emrFont")) return;
    var pc = document.createElement("link"); pc.rel = "preconnect"; pc.href = "https://fonts.gstatic.com"; pc.crossOrigin = ""; document.head.appendChild(pc);
    var l = document.createElement("link"); l.id = "emrFont"; l.rel = "stylesheet";
    l.href = "https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&family=Righteous&display=swap";
    document.head.appendChild(l);
  }

  // ---------- start ----------
  function start() {
    buildMagic();
    if (!buildShell()) return;
    var m = /^#erp-([a-z]+)/.exec(location.hash);
    if (m && modByKey(m[1])) {
      // wait for the main script to connect to the database
      var tries = 0;
      (function wait() { if (db() || tries++ > 40) openModule(m[1], false); else setTimeout(wait, 150); })();
    }
    // the existing "Batch Book" deep link and tab clicks return to Accounts
    document.addEventListener("click", function (e) { if (e.target.closest("#appRoot nav.tabs .tab-btn, [data-goto-tab]") && state.module) openModule(null, true); });
  }
  window.emrErp = { open: function (k) { openModule(k, true); }, modules: MODULES };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
