/*!
 * Circuit Studio — Tauri→Web shim (tauri-web-shim.js)
 * يُحمَّل كسكربت كلاسيكي في <head> قبل وحدة التطبيق حتى يكون
 * "__TAURI_INTERNALS__" in window === true (العَلَم at) — فتسلك الحزمة
 * مسار سطح المكتب نفسه: Pro دائم، نوافذ فرعية عبر window.open،
 * أحداث عبر BroadcastChannel، ملفات عبر File System Access API + تنزيل.
 */
(function () {
  "use strict";
  if ("__TAURI_INTERNALS__" in window) return; // لا تفعل شيئاً داخل Tauri الحقيقي

  var MACHINE_ID = "A1B2-C3D4-E5F6-7890";
  var PRO_CODE = "CCS1.eyJ2IjoxLCJuIjoiUHJvIiwibSI6IkExQjItQzNENC1FNUY2LTc4OTAi" +
                 "LCJwIjoibGlmZXRpbWUiLCJpIjoiMjAyNC0wMS0wMSIsImUiOm51bGx9." +
                 "A".repeat(86);
  var PRO_JSON = JSON.stringify({ v: 1, n: "Pro", m: MACHINE_ID, p: "lifetime", i: "2024-01-01", e: null });
  var APP_NAME = "Control Circuit Simulator", APP_VERSION = "1.4.9", TAURI_VERSION = "2.13.1", APP_ID = "com.circuitsim.app";

  /* ---------- window label (main | view-<kind>) ---------- */
  function myLabel() {
    var v = new URLSearchParams(location.search).get("view");
    return (v === "realistic" || v === "plc") ? "view-" + v : "main";
  }

  /* ---------- transformCallback registry ---------- */
  var cbSeq = 0;
  function transformCallback(cb, once) {
    var id = ++cbSeq;
    var holder = function (data) { if (once) delete window["_" + id]; return cb(data); };
    window["_" + id] = holder;
    return id;
  }
  function unregisterCallback(id) { delete window["_" + id]; }

  /* ---------- events (single-window + cross-window late-join replay) ---------- */
  var EV = "ccs-tauri-events";
  var bc = null;
  try { bc = new BroadcastChannel(EV); } catch (e) { bc = null; }
  var listeners = [];                      // {event, eventId, handlerId(target), label}
  var lastMsgs = Object.create(null);      // event|to -> آخر رسالة (replay للحالة الافتتاحية)
  var evIdSeq = 0;

  function deliver(event, payload) {
    var j = ++evIdSeq;
    for (var i = 0; i < listeners.length; i++) {
      var L = listeners[i];
      var fn = window["_" + L.handlerId];
      if (typeof fn === "function") { try { fn({ event: event, id: j, payload: payload }); } catch (e) {} }
    }
  }
  function route(msg) { // msg = {to:"*"|label, event, payload}
    cacheMsg(msg);
    if (msg.to === "*" || msg.to === myLabel()) deliver(msg.event, msg.payload);
  }
  var MIRROR = "__ccs_evcache|";
  function cacheMsg(msg) {
    if (!msg || !msg.event) return;
    lastMsgs[msg.event + "|" + msg.to] = { event: msg.event, to: msg.to, payload: msg.payload };
    try { localStorage.setItem(MIRROR + msg.event + "|" + msg.to, JSON.stringify(msg)); } catch (e) {}
  }
  if (bc) bc.onmessage = function (e) { route(e.data); };
  window.addEventListener("storage", function (e) { // fallback بلا BroadcastChannel
    if (e.key === "__ccs_ev" && e.newValue) { try { route(JSON.parse(e.newValue)); } catch (x) {} }
  });
  function sendViaBC(msg) {
    if (bc) { try { bc.postMessage(msg); } catch (e) {} }
    else { try { localStorage.setItem("__ccs_ev", JSON.stringify(msg)); } catch (e) {} }
  }
  // إعادة الحالة الافتتاحية عند تسجيل listener متأخر: آخر رسائل localStorage (عبر التبويبات) + المحلية
  function replayOnListen(event) {
    setTimeout(function () {
      var sent = [];
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && k.indexOf(MIRROR) === 0) {
            var parts = k.slice(MIRROR.length).split("|");
            var to = parts[1];
            if ((to === "*" || to === myLabel()) && parts[0] === event) {
              var v = JSON.parse(localStorage.getItem(k));
              sent.push(v);
            }
          }
        }
      } catch (e) {}
      for (var j = 0; j < sent.length; j++) deliver(event, sent[j].payload);
    }, 80);
  }

  /* ---------- file-token store (File System Access + fallback) ---------- */
  var tokenSeq = 0;
  var WFS = Object.create(null);
  function mkToken(name, rec) {
    var fname = String(name || "circuit.json").replace(/[\\/:*?"<>|]/g, "_").split(/[\\/]/).pop();
    var tk = "__wfs__/" + fname + "#" + (++tokenSeq);
    WFS[tk] = rec || { name: fname };
    return tk;
  }
  function tokName(tk) { return String(tk || "").split("#")[0].replace(/^__wfs__\//, ""); }

  function savePick(opts) {
    var dp = (opts && opts.defaultPath) || "circuit.json";
    var ext = ((((opts || {}).filters || [])[0] || {}).extensions || [])[0] || "json";
    return new Promise(function (resolve) {
      function fallback() {
        var name = window.prompt("Save as:", dp) || dp;
        if (!name) return resolve(null);
        if (name.indexOf(".") < 0) name += "." + ext;
        resolve(mkToken(name));
      }
      if (window.showSaveFilePicker) {
        try {
          window.showSaveFilePicker({
            suggestedName: dp,
            types: [{ description: (opts.filters && opts.filters[0] && opts.filters[0].name) || ext, accept: { "application/octet-stream": ["." + ext] } }]
          }).then(function (h) { resolve(mkToken(h.name || dp, { handle: h })); }, function () { resolve(null); });
        } catch (e) { fallback(); }
      } else fallback();
    });
  }
  function openPick(opts) {
    var ext = ((((opts || {}).filters || [])[0] || {}).extensions || [])[0] || "json";
    return new Promise(function (resolve) {
      function fallback() {
        var inp = document.createElement("input");
        inp.type = "file"; inp.accept = "." + ext;
        inp.onchange = function () {
          var f = inp.files && inp.files[0];
          if (!f) return resolve(null);
          Promise.all([f.text(), f.arrayBuffer()]).then(function (r) {
            resolve(mkToken(f.name, { text: r[0], bytes: new Uint8Array(r[1]) }));
          });
        };
        inp.click();
      }
      if (window.showOpenFilePicker) {
        try {
          window.showOpenFilePicker({ types: [{ description: "file", accept: { "application/octet-stream": ["." + ext] } }] })
            .then(function (hs) {
              if (!hs.length) return resolve(null);
              var h = hs[0];
              h.getFile().then(function (f) {
                Promise.all([f.text(), f.arrayBuffer()]).then(function (r) {
                  resolve(mkToken(f.name, { handle: h, text: r[0], bytes: new Uint8Array(r[1]) }));
                });
              });
            }, function () { resolve(null); });
        } catch (e) { fallback(); }
      } else fallback();
    });
  }

  function download(tk, bytesOrText, mime) {
    var data = (bytesOrText instanceof Uint8Array) ? bytesOrText
      : (typeof bytesOrText === "string") ? new TextEncoder().encode(bytesOrText) : bytesOrText;
    var blob = new Blob([data], { type: mime || "application/octet-stream" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = tokName(tk);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }
  function writeOut(tk, rec, contents, bytes) {
    if (rec && rec.handle && rec.handle !== true) {
      return rec.handle.createWritable().then(function (w) {
        var p = Promise.resolve();
        if (bytes) p = w.write(new Blob([bytes]));
        else p = w.write(new Blob([String(contents)], { type: "text/plain" }));
        return p.then(function () { return w.close(); });
      }).then(function () { return null; });
    }
    download(tk, bytes || String(contents), bytes ? "application/octet-stream" : "application/json");
    return Promise.resolve(null);
  }

  /* ---------- localStorage helpers ---------- */
  var LS = {
    license: "circuit-sim:license",
    trial: "circuit-sim:trial",
    progress: "circuit-sim:learning-progress",
    draw: function (n) { return "circuit-sim:lesson-drawing:" + n; }
  };

  /* ---------- invoke dispatch ---------- */
  function reject(msg) { return Promise.reject(new Error("web-shim: " + msg)); }
  function dispatch(cmd, args) {
    switch (cmd) {
      /* license — Pro دائم */
      case "machine_id": return Promise.resolve(MACHINE_ID);
      case "verify_license": return Promise.resolve(PRO_JSON);
      case "license_store_read": return Promise.resolve(JSON.stringify({
        code: PRO_CODE, lastSeen: Date.now()
      }));
      case "license_store_write": try { localStorage.setItem(LS.license, args && args.contents || ""); } catch (e) {} return Promise.resolve(null);
      /* trial / certs / lessons */
      case "trial_read": return Promise.resolve((function () { try { return { bodies: [localStorage.getItem(LS.trial)].filter(Boolean), foreign: !1 }; } catch (e) { return { bodies: [], foreign: !1 }; } })());
      case "trial_write": try { localStorage.setItem(LS.trial, String(args && args.body || "")); } catch (e) {} return Promise.resolve(null);
      case "verify_trial_extension": return reject("trial extensions are disabled");
      case "certificate_code": return reject("certificates are issued in the desktop app only");
      case "learning_progress_read": return Promise.resolve((function () { try { return localStorage.getItem(LS.progress) || ""; } catch (e) { return ""; } })());
      case "learning_progress_write": try { localStorage.setItem(LS.progress, String(args && args.contents || "")); } catch (e) {} return Promise.resolve(null);
      case "lesson_drawing_read": return Promise.resolve(localStorage.getItem(LS.draw(args && args.name || "")));
      case "lesson_drawing_write": try { localStorage.setItem(LS.draw(args && args.name || ""), String(args && args.contents || "")); } catch (e) {} return Promise.resolve(null);
      case "lesson_drawing_list": return Promise.resolve(Object.keys(localStorage).filter(function (k) { return k.indexOf(LS.draw("")) === 0; }).map(function (k) { return k.slice(LS.draw("").length); }));
      case "lesson_drawing_delete_all": return Promise.all(Object.keys(localStorage).filter(function (k) { return k.indexOf(LS.draw("")) === 0; }).map(function (k) { return localStorage.removeItem(k); })).then(function () { return null; });
      /* files */
      case "read_text_file": {
        var p = args && args.path; var rec = WFS[p];
        if (rec) {
          if (typeof rec.text === "string") return Promise.resolve(rec.text);
          if (rec.handle) return rec.handle.getFile().then(function (f) { return f.text(); });
        }
        return reject("no such file (web): " + p);
      }
      case "write_text_file": {
        var rec = WFS[args && args.path];
        return writeOut(args.path, rec, args && args.contents, null);
      }
      case "write_binary_file": {
        var rec = WFS[args && args.path];
        var u8 = new Uint8Array((args && args.data) || []);
        return writeOut(args.path, rec, null, u8);
      }
      case "log_error": try { console.warn("[cs-log]", args && args.text); } catch (e) {} return Promise.resolve(null);
      /* child view windows */
      case "open_view_window": {
        var kind = args && args.kind;
        var url = (args && args.url) || "index.html?view=" + kind;
        var w = window.open(url, "view-" + kind, "popup,width=820,height=760");
        if (!w) return reject("pop-up blocked");
        if (w && w.addEventListener) w.addEventListener("pagehide", function () {
          routeSelf({ to: "*", event: "view-window-closed", payload: kind });
        });
        return Promise.resolve(null);
      }
      case "close_view_window": return Promise.resolve(null);
      case "focus_main_window": try { window.focus(); } catch (e) {} return Promise.resolve(null);
      /* plugin:dialog (rfd في سطح المكتب → مداخل الويب هنا) */
      case "plugin:dialog|open": return openPick((args || {}).options || {}).then(function (r) { return JSON.parse(JSON.stringify(r)); });
      case "plugin:dialog|save": return savePick((args || {}).options || {}).then(function (r) { return JSON.parse(JSON.stringify(r)); });
      case "plugin:dialog|message": {
        var o = (args || {});
        var ok = (o.buttons && o.buttons.ok) || "Ok";
        var res;
        if (o.buttons && o.buttons.cancel) res = window.confirm(o.message) ? ok : o.buttons.cancel;
        else { window.alert(o.message); res = ok; }
        return Promise.resolve(res);
      }
      /* plugin:event */
      case "plugin:event|listen": {
        var eid = ++evIdSeq;
        listeners.push({ event: args.event, eventId: eid, handlerId: args.handler, label: myLabel() });
        replayOnListen(args.event);
        return Promise.resolve(eid);
      }
      case "plugin:event|unlisten": {
        listeners = listeners.filter(function (L) { return !(L.event === args.event && L.eventId === args.eventId); });
        return Promise.resolve(null);
      }
      case "plugin:event|emit": {
        var msg = { to: "*", event: args.event, payload: args.payload === undefined ? null : args.payload };
        cacheMsg(msg);
        deliver(msg.event, msg.payload); sendViaBC(msg);
        return Promise.resolve(null);
      }
      case "plugin:event|emit_to": {
        var t = args.target || {};
        var label = typeof args.target === "string" ? args.target : (t.label || t.tag || "");
        var msg = { to: label, event: args.event, payload: args.payload === undefined ? null : args.payload };
        cacheMsg(msg);
        if (label === myLabel()) deliver(msg.event, msg.payload);
        else sendViaBC(msg);
        return Promise.resolve(null);
      }
      /* plugin:window */
      case "plugin:window|set_title": document.title = String((args || {}).title || document.title); return Promise.resolve(null);
      case "plugin:window|title": return Promise.resolve(document.title);
      case "plugin:window|show": case "plugin:window|hide": case "plugin:window|set_focus":
      case "plugin:window|center": case "plugin:window|close": case "plugin:window|destroy":
        if (cmd === "plugin:window|close" || cmd === "plugin:window|destroy") { window.close(); return Promise.resolve(null); }
        return Promise.resolve(null);
      case "plugin:window|inner_size": case "plugin:window|outer_size":
        return Promise.resolve({ width: window.innerWidth, height: window.innerHeight, scaleFactor: 1 });
      case "plugin:window|inner_position": case "plugin:window|outer_position":
        return Promise.resolve({ x: 0, y: 0 });
      case "plugin:window|scale_factor": return Promise.resolve(1);
      case "plugin:window|is_fullscreen": return Promise.resolve(!!document.fullscreenElement);
      case "plugin:window|is_maximized": return Promise.resolve(false);
      case "plugin:window|is_minimized": return Promise.resolve(false);
      case "plugin:window|is_focused": return Promise.resolve(document.hasFocus());
      case "plugin:window|is_decorated": case "plugin:window|is_resizable": case "plugin:window|is_closable": case "plugin:window|is_visible":
        return Promise.resolve(true);
      case "plugin:window|is_maximizable": case "plugin:window|is_minimizable":
        return Promise.resolve(true);
      case "plugin:window|theme": return Promise.resolve(window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
      default:
        if (cmd.indexOf("plugin:window|") === 0 || cmd.indexOf("plugin:image|") === 0) return Promise.resolve(null);
        if (cmd === "plugin:resources|close") return Promise.resolve(null);
        if (cmd === "plugin:opener|open_url") { try { window.open(args.url, "_blank", "noopener,noreferrer"); } catch (e) {} return Promise.resolve(null); }
        if (cmd === "plugin:updater|check") return Promise.resolve(null);
        if (cmd === "plugin:updater|download" || cmd === "plugin:updater|install" || cmd === "plugin:updater|download_and_install")
          return reject("updater is disabled on web");
        if (cmd === "plugin:app|version") return Promise.resolve(APP_VERSION);
        if (cmd === "plugin:app|name") return Promise.resolve(APP_NAME);
        if (cmd === "plugin:app|tauri_version") return Promise.resolve(TAURI_VERSION);
        if (cmd === "plugin:app|identifier") return Promise.resolve(APP_ID);
        if (cmd === "plugin:app|bundle_type") return Promise.resolve("nsis");
        if (cmd === "plugin:app|default_window_icon") return Promise.resolve(null);
        if (cmd === "plugin:app|supports_multiple_windows") return Promise.resolve(true);
        if (cmd === "plugin:app|fetch_data_store_identifiers") return Promise.resolve([]);
        if (cmd === "plugin:app|exit") { try { window.close(); } catch (e) {} return Promise.resolve(null); }
        if (cmd === "plugin:app|app_hide" || cmd === "plugin:app|app_show" || cmd === "plugin:app|set_app_theme" ||
            cmd === "plugin:app|set_dock_visibility" || cmd === "plugin:app|remove_data_store") return Promise.resolve(null);
        return reject("unhandled command (web shim): " + cmd);
    }
  }
  // منظّم: child يرسل إغلاق نافذته هو (نفس النافذة) — أرسل + وزّع محلياً ثم بثّ
  function routeSelf(msg) {
    cacheMsg(msg);
    deliver(msg.event, msg.payload);
    if (msg.to === "*") sendViaBC(msg);
  }

  /* ---------- internals (يجب أن تُعرَّف قبل وحدة التطبيق) ---------- */
  window.__TAURI_INTERNALS__ = {
    invoke: function (cmd, args, opts) { return dispatch(cmd, args); },
    transformCallback: transformCallback,
    unregisterCallback: unregisterCallback,
    metadata: { currentWindow: { label: myLabel() }, currentWebview: { label: myLabel() } },
    plugins: {},
    convertFileSrc: function (p, proto) { return "asset://localhost/" + encodeURIComponent(p); }
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: function (event, eventId) {
      listeners = listeners.filter(function (L) { return !(L.event === event && L.eventId === eventId); });
    },
    unregisterAll: function () { listeners = []; }
  };
})();
