// demo-app.js — demo data for the marketing captures (capture.json).
//
// Runs in the page before PoPo's own scripts (screenshot-ui.mjs
// "initScript"). It stands in for the Tauri bridge, so the app renders
// as it does on a PC with some history, and seeds localStorage with
// modes, snippets, dictionary entries and a connected Google Cloud key.
// Everything here is made up. Nothing reaches Rust, Google or Firebase.

(() => {
  const now = Date.now();
  const min = 60 * 1000;
  const hour = 60 * min;
  const day = 24 * hour;

  // ── Sessions (History, Stats) ─────────────────────────────────────
  const raw = [
    [8 * min, "Slack", "mode-casual", 14, "Pushed the fix for the login timeout. Can someone from QA give it a quick look before the 4 pm release?"],
    [26 * min, "Outlook", "mode-email", 41, "Hi Priya, thanks for sending the Q3 numbers. The renewal rate looks strong, but I'd like to understand the dip in September before Thursday's review. Could you pull the cohort breakdown by region? Best regards, Aarav"],
    [52 * min, "Visual Studio Code", "mode-code", 9, "// Retry the upload with exponential backoff, capped at five attempts."],
    [1.3 * hour, "Notion", "mode-auto", 63, "Design review notes: 1. Ship the new onboarding behind a flag on Monday. 2. Keep the old settings page until usage drops below 5%. 3. Revisit the pricing copy with marketing next sprint."],
    [2.1 * hour, "Chrome", "mode-auto", 7, "best ramen near Indiranagar open late"],
    [3.4 * hour, "Microsoft Word", "mode-professional", 118, "The pilot met all three success criteria. Average handling time fell by 18 percent, customer satisfaction rose to 4.6 out of 5, and no critical incidents were reported during the four-week trial. We recommend extending it to the Pune and Hyderabad teams in January."],
    [1 * day + 2 * hour, "Slack", "mode-casual", 11, "Running ten minutes late, start without me and I'll catch up on the notes."],
    [1 * day + 4 * hour, "Outlook", "mode-email", 52, "Hi Meera, attaching the signed agreement. The first invoice goes out on the 1st, and payment terms are 30 days as we discussed. Let me know if your finance team needs anything else from us. Thanks, Aarav"],
    [1 * day + 6 * hour, "Microsoft Teams", "mode-casual", 6, "Can we push the sync to 3:30? I'm still on the vendor call."],
    [2 * day + 3 * hour, "Notion", "mode-auto", 38, "Interview with the Bengaluru clinic: they print every prescription twice because the pharmacy system can't read the PDF. Biggest ask is a shared queue for the front desk."],
    [3 * day + 1 * hour, "Chrome", "mode-auto", 9, "how to export a Figma frame as an SVG with outlined text"],
    [4 * day + 5 * hour, "Microsoft Word", "mode-professional", 84, "Our recommendation is to consolidate the three regional dashboards into one, with role-based views for sales, support and finance. This removes duplicate data pipelines and cuts reporting time from two days to an afternoon."],
  ];
  const sessions = raw.map(([ago, appName, modeId, seconds, text], i) => ({
    session: {
      id: `demo-${String(i + 1).padStart(2, "0")}`,
      createdAt: now - ago,
      durationMs: seconds * 1000 + 400,
      wordCount: text.split(/\s+/).length,
      language: "en-IN",
      modeId,
      rawTranscript: text,
      formattedTranscript: text,
      appName,
      gcpCostEstimate: Math.round((seconds / 60) * 0.009 * 10000) / 10000,
    },
    owner: null,
    upload: false,
  }));

  // ── localStorage seeds ────────────────────────────────────────────
  const seed = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  localStorage.setItem("popo:first-run-complete", "1");
  localStorage.setItem("popo:first-run-dictation-count", "99");
  const settings = JSON.parse(localStorage.getItem("popo:settings") || "{}");
  seed("popo:settings", {
    ...settings,
    autoFormat: true,
    storeAudio: true,
    defaultModeId: "mode-auto",
    pasteOverrides: [
      { appName: "Visual Studio Code", keystroke: "Ctrl+Shift+V" },
      { appName: "Windows Terminal", keystroke: "Ctrl+Shift+V" },
    ],
  });
  seed("popo:gcp", {
    serviceAccountJsonPath: "C:\\Users\\aarav\\Keys\\popo-dictation.json",
    projectId: "aarav-dictation",
    lastConnectionTest: now - 20 * min,
    lastConnectionOk: true,
    geminiApiKey: null,
    geminiProvider: "vertex",
    vertexLocation: "global",
  });
  seed("popo:snippets", [
    { id: "snippet-1", trigger: "sign off", value: "Best regards,\nAarav Mehta\nProduct Lead, Northwind", label: "Email sign-off", createdAt: now - 20 * day, updatedAt: now - 20 * day, usageCount: 48 },
    { id: "snippet-2", trigger: "my address", value: "4th Floor, 12 Residency Road, Bengaluru 560025", label: "Office address", createdAt: now - 18 * day, updatedAt: now - 18 * day, usageCount: 17 },
    { id: "snippet-3", trigger: "standup link", value: "https://meet.example.com/team-standup", label: "Standup meeting", createdAt: now - 10 * day, updatedAt: now - 10 * day, usageCount: 31 },
    { id: "snippet-4", trigger: "thanks note", value: "Thanks for the quick turnaround, this really helps.", createdAt: now - 6 * day, updatedAt: now - 6 * day, usageCount: 9 },
  ]);
  seed(
    "popo:dictionary",
    ["Aarav", "Priya Raman", "Indiranagar", "Northwind", "Kubernetes", "PostgreSQL", "Vertex AI", "OKRs", "Hyderabad", "Figma"].map(
      (phrase, i) => ({ id: `dict-${i + 1}`, phrase, createdAt: now - (30 - i) * day, pinned: i < 2 }),
    ),
  );

  // ── The Tauri bridge ──────────────────────────────────────────────
  const callbacks = {};
  let nextCallback = 1;
  const answers = {
    // App icons come from the build's app-icons.js (real logos drawn to
    // PNG); the History row falls back to the session's own icon.
    cmd_local_sessions_list: async () => {
      const icons = (await window.__popoDemoIcons) ?? {};
      return sessions.map((s) => ({ ...s, session: { ...s.session, appIcon: icons[s.session.appName] } }));
    },
    cmd_list_mics: () => [
      { id: "", name: "System default microphone", isDefault: true },
      { id: "Microphone (Jabra Evolve2 65)", name: "Microphone (Jabra Evolve2 65)", isDefault: true },
      { id: "Microphone Array (Realtek)", name: "Microphone Array (Realtek)", isDefault: false },
    ],
    cmd_get_gcp_config: () => ({
      configured: true,
      serviceAccountPath: "C:\\Users\\aarav\\Keys\\popo-dictation.json",
      projectId: "aarav-dictation",
    }),
    cmd_gcp_test_connection: () => ({ ok: true, message: "Connected to Google Cloud." }),
    cmd_get_gemini_api_key: () => null,
    cmd_list_recoveries: () => [],
    cmd_list_running_apps: () => [],
    "plugin:event|listen": () => nextCallback++,
  };
  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
    transformCallback(callback) {
      const id = nextCallback++;
      callbacks[id] = callback;
      return id;
    },
    unregisterCallback(id) {
      delete callbacks[id];
    },
    convertFileSrc: (path) => path,
    async invoke(cmd, args) {
      const answer = answers[cmd];
      if (answer) return answer(args);
      return /list/.test(cmd) ? [] : null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
})();
