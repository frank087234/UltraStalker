/* Ultra Stalker Private Sync v1. The token is user-generated and never bundled. */
(function () {
  "use strict";
  const TOKEN_KEY = "us-private-sync-token";
  const VERSION_KEY = "us-private-sync-version";
  const SNAP_KEY = "us-private-sync-last-snapshot";
  const STATE_KEYS = {
    profiles: "us-web-profiles",
    text: "us-web-text-profiles",
    disabled: "us-web-disabled",
    favs: "us-web-favorites"
  };
  const $ = (id) => document.getElementById(id);
  const apiBase = () => String((window.US_WEB_CONFIG && window.US_WEB_CONFIG.relay) || "https://ultrastalker-web.zeidanhass.workers.dev").replace(/\/+$/, "");
  let timer = null, busy = false, applying = false;
  function token() { try { return sessionStorage.getItem(TOKEN_KEY) || ""; } catch (_) { return ""; } }
  function status(message, kind) {
    const el = $("privateSyncResult");
    if (el) { el.className = "connection-result" + (kind ? " " + kind : ""); el.textContent = message; }
  }
  function localState() {
    const out = {};
    for (const [name, key] of Object.entries(STATE_KEYS)) {
      try { out[name] = JSON.parse(localStorage.getItem(key) || "[]"); }
      catch (_) { out[name] = []; }
    }
    // Canonicalise saved + legacy text imports into one source list. Disabled text
    // rows are intentional deletions; omit them so they cannot reappear on Android.
    const normUrl = (v) => String(v || "").trim().replace(/\/+$/, "").toLowerCase();
    const disabled = new Set((Array.isArray(out.disabled) ? out.disabled : []).filter(Array.isArray).map((k) => normUrl(k[0]) + "|" + String(k[1] || "").toUpperCase()));
    const merged = [];
    const seen = new Set();
    for (const raw of [].concat(Array.isArray(out.profiles) ? out.profiles : [], Array.isArray(out.text) ? out.text : [])) {
      if (!raw || typeof raw !== "object") continue;
      const portal = normUrl(raw.portal || raw.url);
      if (!portal) continue;
      const m3u = String(raw.source_type || "").toLowerCase() === "m3u" || ["m3u", "xtream"].includes(String(raw.playlist_mode || "").toLowerCase());
      const mac = String(raw.mac || "").toUpperCase();
      if (disabled.has(portal + "|" + mac) || (m3u && [...disabled].some((key) => key.startsWith(portal + "|")))) continue;
      const identity = portal + (m3u ? "|m3u" : "|" + mac);
      if (seen.has(identity)) continue;
      seen.add(identity);
      merged.push(raw);
    }
    out.profiles = merged;
    out.text = [];
    out.disabled = [];
    return out;
  }
  function hasLocalData(state) {
    return Object.values(state).some((v) => Array.isArray(v) ? v.length > 0 : v && Object.keys(v).length > 0);
  }
  function fingerprint(state) { return JSON.stringify(state); }
  async function request(path, options) {
    const t = token();
    if (!t) throw new Error("Generate or enter your private sync token first.");
    const response = await fetch(apiBase() + path, Object.assign({
      cache: "no-store",
      headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }
    }, options || {}));
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || ("Sync request failed (" + response.status + ")"));
      error.status = response.status; error.data = data; throw error;
    }
    return data;
  }
  function applyState(state) {
    if (!state || typeof state !== "object") return;
    applying = true;
    try {
      for (const [name, key] of Object.entries(STATE_KEYS)) {
        if (Object.prototype.hasOwnProperty.call(state, name)) localStorage.setItem(key, JSON.stringify(state[name]));
      }
      localStorage.setItem(SNAP_KEY, fingerprint(localState()));
      window.dispatchEvent(new CustomEvent("us-private-sync-applied"));
    } finally { applying = false; }
  }
  function remember(version, state) {
    localStorage.setItem(VERSION_KEY, String(version));
    localStorage.setItem(SNAP_KEY, fingerprint(state));
  }
  async function syncNow({ interactive = true } = {}) {
    if (busy) return;
    if (!token()) { status("Enter or generate a private sync token to enable sync."); return; }
    busy = true;
    try {
      status("Checking private sync…");
      const remote = await request("/sync/v1/state", { method: "GET" });
      const local = localState();
      const localFp = fingerprint(local);
      const lastFp = localStorage.getItem(SNAP_KEY);
      const versionRaw = localStorage.getItem(VERSION_KEY);
      const knownVersion = versionRaw == null ? null : Number(versionRaw);
      const dirty = lastFp != null && localFp !== lastFp;
      if (knownVersion == null && remote.version > 0 && hasLocalData(local)) {
        if (interactive) {
          const useLocal = confirm("This sync token already has cloud data. OK = replace the cloud copy with this browser's sources. Cancel = download the cloud copy and replace this browser's sources.");
          if (useLocal) {
            const saved = await request("/sync/v1/state", { method: "PUT", body: JSON.stringify({ expectedVersion: remote.version, state: local }) });
            remember(saved.version, local);
            status("This browser's sources were uploaded. Connect Android using the same token.", "good");
          } else {
            applyState(remote.state);
            remember(remote.version, remote.state);
            status("Cloud sources downloaded to this browser.", "good");
          }
        } else status("Initial sync needs a choice: press Sync now to choose whether to upload this browser or download cloud data.", "bad");
        return;
      }
      if (knownVersion != null && remote.version !== knownVersion && dirty) {
        if (interactive) {
          const useLocal = confirm("Sync conflict: both this browser and another device changed. OK = upload this browser's sources over the current cloud copy. Cancel = download cloud sources and replace this browser's list.");
          if (useLocal) {
            const saved = await request("/sync/v1/state", { method: "PUT", body: JSON.stringify({ expectedVersion: remote.version, state: local }) });
            remember(saved.version, local);
            status("Conflict resolved: this browser's sources uploaded (version " + saved.version + ").", "good");
          } else {
            applyState(remote.state);
            remember(remote.version, localState());
            status("Conflict resolved: cloud sources downloaded to this browser.", "good");
          }
        } else status("Sync conflict: both this browser and another device changed. Press Sync now to choose which copy to keep.", "bad");
        return;
      }
      if (remote.version > 0 && !dirty && (knownVersion == null || remote.version > knownVersion)) {
        applyState(remote.state);
        remember(remote.version, remote.state);
        status("Cloud changes downloaded (version " + remote.version + ").", "good");
        return;
      }
      if (dirty || (remote.version === 0 && knownVersion == null && hasLocalData(local))) {
        const saved = await request("/sync/v1/state", { method: "PUT", body: JSON.stringify({ expectedVersion: remote.version, state: local }) });
        remember(saved.version, local);
        status("Sources synced to cloud (version " + saved.version + ").", "good");
        return;
      }
      remember(remote.version, remote.state || local);
      status("Private sync is up to date (version " + remote.version + ").", "good");
    } catch (e) {
      status((e.status === 409 ? "Sync conflict. " : "") + (e.message || "Sync failed."), "bad");
    } finally { busy = false; }
  }
  function schedule() {
    if (applying || !token()) return;
    clearTimeout(timer);
    timer = setTimeout(() => syncNow({ interactive: false }), 1200);
  }
  function generateToken() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    let binary = "";
    bytes.forEach((b) => binary += String.fromCharCode(b));
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function initPanel() {
    const input = $("privateSyncToken");
    if (input) {
      input.value = token();
      $("privateSyncGenerate")?.addEventListener("click", () => {
        input.value = generateToken();
        status("New token generated. Save it, then use exactly the same token in Android. Keep it private.", "good");
      });
      $("privateSyncReveal")?.addEventListener("click", () => {
        const showing = input.type === "text";
        input.type = showing ? "password" : "text";
        $("privateSyncReveal").textContent = showing ? "Show token" : "Hide token";
      });
      $("privateSyncSave")?.addEventListener("click", async () => {
        const value = input.value.trim();
        if (!/^[A-Za-z0-9_-]{40,128}$/.test(value)) { status("Token must be a random URL-safe string of 40–128 characters.", "bad"); return; }
        sessionStorage.setItem(TOKEN_KEY, value);
        localStorage.removeItem(VERSION_KEY);
        localStorage.removeItem(SNAP_KEY);
        status("Token saved in this browser. Checking the cloud account…");
        await syncNow({ interactive: true });
      });
      $("privateSyncNow")?.addEventListener("click", () => syncNow({ interactive: true }));
      $("privateSyncForget")?.addEventListener("click", () => {
        if (!confirm("Forget the sync token on this browser? Local portals will remain here, but automatic sync will stop.")) return;
        sessionStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(VERSION_KEY);
        localStorage.removeItem(SNAP_KEY);
        input.value = "";
        status("Sync disconnected on this browser. Local portals were not deleted.");
      });
    }
    if (token()) syncNow({ interactive: false });
    // Pull changes while the page is open. Local writes are also pushed by engine.js.
    setInterval(() => { if (token() && !busy) syncNow({ interactive: false }); }, 30000);
  }
  window.USPrivateSync = { syncNow: () => syncNow({ interactive: true }), schedule, token: () => token() };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initPanel);
  else initPanel();
})();
