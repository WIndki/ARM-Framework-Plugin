export const styles = `
:root{color-scheme:light;--ink:#172126;--muted:#647177;--line:#d9e0df;--paper:#f5f7f4;--panel:#fff;--green:#1c6b57;--mint:#e8f3ef;--red:#9f3a33;font:15px/1.5 Inter,ui-sans-serif,system-ui,sans-serif}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink)}header{height:68px;padding:0 28px;display:flex;align-items:center;justify-content:space-between;background:#fff;border-bottom:1px solid var(--line);position:sticky;top:0;z-index:2}h1{font-size:19px;margin:0}h2{font-size:19px;margin:0 0 16px}h3{font-size:15px;margin:0 0 10px}.brand{display:flex;align-items:center;gap:12px}.mark{width:32px;height:32px;border-radius:10px;background:var(--green);color:#fff;display:grid;place-items:center;font-weight:700}.layout{display:grid;grid-template-columns:220px minmax(0,1fr);min-height:calc(100vh - 68px)}nav{background:#eef2ef;padding:22px 14px;border-right:1px solid var(--line)}nav button{width:100%;text-align:left;border:0;background:transparent;padding:11px 12px;margin:3px 0;border-radius:9px;color:var(--muted);cursor:pointer;font:inherit}nav button[aria-selected=true]{background:#fff;color:var(--green);font-weight:650;box-shadow:0 1px 3px #1b38220c}main{padding:28px;max-width:1440px;width:100%;margin:auto}.toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:18px}.tabs{display:flex;gap:7px;border-bottom:1px solid var(--line);margin-bottom:16px}.tabs button{background:none;border:0;padding:10px 14px;color:var(--muted);cursor:pointer;border-bottom:2px solid transparent;font:inherit}.tabs button[aria-selected=true]{color:var(--green);border-color:var(--green)}.grid{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(260px,.8fr);gap:16px}.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px;min-width:0;margin:12px 0}.scroll{max-height:70vh;overflow:auto}.content{white-space:pre-wrap;overflow-wrap:anywhere}.block{padding:12px 0;border-bottom:1px solid #edf0ee}.block:last-child{border:0}.status{font-size:12px;padding:3px 8px;border-radius:99px;background:var(--mint);color:var(--green)}.muted{color:var(--muted)}label{display:grid;gap:5px;font-size:13px;color:var(--muted);margin:10px 0}input,select,textarea{width:100%;padding:9px 10px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--ink);font:inherit}textarea{min-height:75px}button.action{border:1px solid var(--line);background:#fff;padding:8px 12px;border-radius:8px;cursor:pointer;color:var(--ink);font:inherit}button.primary{background:var(--green);border-color:var(--green);color:#fff}.error{color:var(--red)}.asset{display:block;max-width:100%;max-height:260px;border-radius:8px;margin:8px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f7f9f7;padding:12px;border-radius:8px;max-height:52vh;overflow:auto}@media(max-width:760px){.layout{grid-template-columns:1fr}nav{display:flex;gap:4px;padding:8px;border-right:0;border-bottom:1px solid var(--line);position:sticky;top:68px;z-index:1}nav button{width:auto;white-space:nowrap;padding:8px}main{padding:16px}.grid{grid-template-columns:1fr}header{padding:0 16px}}`;

export const app = String.raw`
const $ = (selector) => document.querySelector(selector);
const all = (selector) => [...document.querySelectorAll(selector)];
const anchorPattern = /(?:memories_\d+)?#\^([es]\d+)/u;
const imagePattern = /\.(png|jpe?g|webp|gif)$/iu;
const configFields = ["enabled", "memorizerProvider", "memorizerModel", "baseUrl", "apiKeyEnv", "memoryScope", "maxDeltaChars", "maxActiveLines", "maxActiveBytes", "maxVerificationRetries", "maxImageBytes"];
const configChoices = {
  enabled: ["true", "false"],
  memorizerProvider: ["openai", "anthropic", "openai-compatible"],
  memoryScope: ["workspace", "session"],
};
const state = {
  workspace: new URLSearchParams(location.search).get("workspace") || $("meta[name=arm-workspace]").content,
  session: "",
  selectedFile: "memories.md",
  memory: null,
  archives: [],
  config: null,
  scope: "workspace",
  semanticStatus: "all",
};

async function api(url, options = {}) {
  const response = await fetch(url, {
    cache: "no-store",
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || response.statusText);
  return value;
}

function query() {
  return new URLSearchParams({ workspace: state.workspace, ...(state.session ? { session: state.session } : {}) });
}

function show(element, value) {
  element.replaceChildren(document.createTextNode(value || ""));
}

function showResult(selector, message, failed = false) {
  const element = $(selector);
  element.textContent = message;
  element.classList.toggle("error", failed);
}

async function reload(selector, load) {
  try {
    await load();
    showResult(selector, "");
  } catch (error) {
    showResult(selector, error instanceof Error ? error.message : "Reload failed", true);
  }
}

function setTab(name) {
  all("nav button").forEach((button) => button.setAttribute("aria-selected", String(button.dataset.tab === name)));
  all("[data-panel]").forEach((panel) => { panel.hidden = panel.dataset.panel !== name; });
}

function addField(label, name, value, type = "text") {
  const wrapper = document.createElement("label");
  wrapper.append(document.createTextNode(label));
  const input = document.createElement("input");
  input.type = type;
  input.name = name;
  if (value !== undefined && value !== null) input.value = value;
  wrapper.append(input);
  return wrapper;
}

function jumpToAnchor(id) {
  $("#block-" + id)?.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function followMemoryLink(target) {
  const clean = target.split("|")[0];
  const match = clean.match(/^(?:(memories_\d+)#)?#?\^([es]\d+)$/u);
  if (!match) return;
  const archive = match[1] ? match[1] + ".md" : state.selectedFile;
  if (state.archives.includes(archive)) {
    state.selectedFile = archive;
    $("#archive").value = archive;
    await loadMemory();
  }
  jumpToAnchor(match[2]);
}

function renderMemory(data) {
  state.memory = data;
  const root = $("#vault");
  const tabs = document.createElement("div");
  tabs.className = "tabs";
  for (const name of ["Rendered", "Raw Markdown"]) {
    const button = document.createElement("button");
    button.textContent = name;
    button.setAttribute("aria-selected", String((root.dataset.view || "Rendered") === name));
    button.onclick = () => { root.dataset.view = name; renderMemory(state.memory); };
    tabs.append(button);
  }
  root.replaceChildren(tabs);
  const body = document.createElement("div");
  body.className = "scroll";
  if (root.dataset.view === "Raw Markdown") {
    const raw = document.createElement("pre");
    raw.textContent = data.content;
    body.append(raw);
  } else {
    for (const [section, blocks] of [["Episodic", data.document.episodics], ["Semantic", data.document.semantics]]) {
      const heading = document.createElement("h3");
      heading.textContent = section;
      body.append(heading);
      for (const block of blocks) {
        if (section === "Semantic" && state.semanticStatus !== "all" && (block.status || "active") !== state.semanticStatus) continue;
        const item = document.createElement("article");
        item.className = "block";
        item.id = "block-" + block.id;
        const toolbar = document.createElement("div");
        toolbar.className = "toolbar";
        const id = document.createElement("button");
        id.className = "action";
        id.textContent = "^" + block.id;
        id.onclick = () => jumpToAnchor(block.id);
        const status = document.createElement("span");
        status.className = "status";
        status.textContent = block.status || "active";
        toolbar.append(id, status);
        item.append(toolbar);
        const text = document.createElement("div");
        text.className = "content";
        text.textContent = block.text;
        item.append(text);
        for (const link of block.wikilinks) {
          const anchor = link.target.match(anchorPattern);
          if (anchor) {
            const button = document.createElement("button");
            button.className = "action";
            button.textContent = link.target.split("|")[0];
            button.onclick = () => reload("#action-result", () => followMemoryLink(link.target));
            item.append(button);
          }
          const target = link.embed ? link.target.split("|")[0].split("#")[0] : "";
          if (target && imagePattern.test(target)) {
            const image = document.createElement("img");
            image.className = "asset";
            image.alt = "Memory asset";
            const params = query();
            params.set("path", target);
            image.src = "/api/asset?" + params;
            item.append(image);
          }
        }
        body.append(item);
      }
    }
  }
  root.append(body);
}

async function loadMemory() {
  const active = await api("/api/memory?" + query());
  state.archives = active.archives;
  if (state.selectedFile !== "memories.md" && !state.archives.includes(state.selectedFile))
    state.selectedFile = "memories.md";
  const select = $("#archive");
  select.replaceChildren();
  for (const filename of ["memories.md", ...state.archives]) {
    const option = document.createElement("option");
    option.value = filename;
    option.textContent = filename;
    select.append(option);
  }
  select.value = state.selectedFile;
  const data = state.selectedFile === "memories.md"
    ? active
    : await api("/api/memory/archive/" + encodeURIComponent(state.selectedFile) + "?" + query());
  renderMemory(data);
}

async function loadConfig() {
  state.config = await api("/api/config?" + query());
  $("#config-scope").value = state.scope;
  const form = $("#config-form");
  form.replaceChildren();
  const values = state.config[state.scope];
  const effective = state.config.effective;
  for (const key of configFields) {
    const choices = configChoices[key];
    if (choices) {
      const label = document.createElement("label");
      label.append(document.createTextNode(key));
      const select = document.createElement("select");
      select.name = key;
      const inherit = document.createElement("option");
      inherit.value = "";
      inherit.textContent = "— inherit / default —";
      select.append(inherit);
      for (const value of choices) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value;
        select.append(option);
      }
      select.value = values[key] === undefined ? "" : String(values[key]);
      if (values[key] === undefined && effective[key] !== undefined)
        select.title = "Inherited value: " + effective[key];
      label.append(select);
      form.append(label);
    } else {
      const field = addField(key, key, values[key], key.startsWith("max") ? "number" : "text");
      const input = field.querySelector("input");
      if (values[key] === undefined) {
        input.value = "";
        if (effective[key] !== undefined) input.placeholder = String(effective[key]);
      }
      form.append(field);
    }
  }
  form.append(addField("API key (leave empty to retain)", "apiKey", "", "password"));
  const note = document.createElement("p");
  note.className = "muted";
  note.textContent = state.config.hasApiKey ? "A key is configured. Update or clear it below." : "No API key is configured.";
  form.append(note);
  const clear = document.createElement("label");
  const clearInput = document.createElement("input");
  clearInput.type = "checkbox";
  clearInput.name = "clearApiKey";
  clear.append(clearInput, document.createTextNode("Clear stored API key"));
  form.append(clear);
}

async function saveConfig(event) {
  event.preventDefault();
  try {
    const values = new FormData(event.currentTarget);
    const overrides = {};
    const clearKeys = [];
    const previous = state.config[state.scope];
    for (const key of configFields) {
      const value = values.get(key);
      if (value === null || String(value).trim() === "") {
        if (previous[key] !== undefined) clearKeys.push(key);
        continue;
      }
      overrides[key] = key === "enabled" ? value === "true"
        : key.startsWith("max") ? Number(value) : String(value).trim();
    }
    const apiKey = values.get("apiKey");
    if (apiKey !== null && String(apiKey).trim() !== "") overrides.apiKey = String(apiKey);
    await api("/api/config", {
      method: "PUT",
      body: JSON.stringify({ scope: state.scope, ...(state.scope === "workspace" ? { workspaceRoot: state.workspace } : {}), overrides, clearKeys, clearApiKey: values.get("clearApiKey") === "on" }),
    });
    await loadConfig();
    showResult("#config-result", "Configuration saved.");
  } catch (error) {
    showResult("#config-result", error instanceof Error ? error.message : "Configuration update failed", true);
  }
}

async function testConnection() {
  try {
    const form = new FormData($("#config-form"));
    const overrides = {};
    for (const key of ["memorizerProvider", "memorizerModel", "baseUrl", "apiKeyEnv"]) {
      const value = form.get(key);
      if (value !== null && String(value).trim() !== "") overrides[key] = String(value).trim();
    }
    const apiKey = form.get("apiKey");
    if (apiKey !== null && String(apiKey).trim() !== "") overrides.apiKey = String(apiKey);
    const result = await api("/api/config/test-connection", { method: "POST", body: JSON.stringify({ workspaceRoot: state.workspace, overrides }) });
    showResult("#config-result", result.message + " (" + result.latencyMs + " ms)", !result.ok);
  } catch (error) {
    showResult("#config-result", error instanceof Error ? error.message : "Connection test failed", true);
  }
}

async function loadRuntime() {
  const [status, telemetry, changelog] = await Promise.all([
    api("/api/status?" + query()),
    api("/api/telemetry?" + query()),
    api("/api/changelog?" + query()),
  ]);
  show($("#runtime-state"), JSON.stringify(status, null, 2));
  show($("#telemetry"), JSON.stringify(telemetry, null, 2));
  const history = document.createDocumentFragment();
  for (const entry of changelog) {
    const section = document.createElement("section");
    const heading = document.createElement("h3");
    heading.textContent = "Version " + entry.version;
    const diff = document.createElement("pre");
    diff.textContent = entry.changes.map((change) => {
      const prior = change.previousStatus ? change.previousStatus + " → " : "+ ";
      return prior + change.status + "  " + change.text;
    }).join("\n");
    section.append(heading, diff);
    history.append(section);
  }
  $("#changelog").replaceChildren(history);
}

async function action(endpoint, payload) {
  try {
    const result = await api(endpoint, { method: "POST", body: JSON.stringify(payload) });
    await loadRuntime();
    showResult("#action-result", JSON.stringify(result));
  } catch (error) {
    showResult("#action-result", error instanceof Error ? error.message : "Action failed", true);
  }
}

function refresh() {
  return Promise.all([
    reload("#config-result", loadConfig),
    reload("#action-result", () => Promise.all([loadMemory(), loadRuntime()])),
  ]);
}

$("#workspace").value = state.workspace;
$("#workspace").onchange = () => { state.workspace = $("#workspace").value; return refresh(); };
$("#session").onchange = () => { state.session = $("#session").value; return refresh(); };
$("#archive").onchange = () => { state.selectedFile = $("#archive").value; return reload("#action-result", loadMemory); };
$("#semantic-filter").onchange = () => { state.semanticStatus = $("#semantic-filter").value; if (state.memory) renderMemory(state.memory); };
$("#config-scope").onchange = () => { state.scope = $("#config-scope").value; return reload("#config-result", loadConfig); };
$("#config-form").onsubmit = saveConfig;
$("#test-connection").onclick = testConnection;
$("#verify").onclick = () => action("/api/verify", { workspaceRoot: state.workspace, ...(state.session ? { sessionId: state.session } : {}) });
$("#drain").onclick = () => action("/api/drain", { workspaceRoot: state.workspace, ...(state.session ? { sessionId: state.session } : {}) });
all("nav button").forEach((button) => { button.onclick = () => setTab(button.dataset.tab); });
setTab("vault");
refresh();
`;

export const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>ARM Memory</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <header><div class="brand"><span class="mark">A</span><h1>ARM Memory</h1></div><span class="muted">Local workspace memory</span></header>
  <div class="layout">
    <nav aria-label="Main navigation">
      <button data-tab="vault" aria-selected="true">Memory Vault</button>
      <button data-tab="config" aria-selected="false">Configuration</button>
      <button data-tab="runtime" aria-selected="false">Runtime &amp; Telemetry</button>
    </nav>
    <main>
      <div id="action-result" role="status"></div>
      <section data-panel="vault">
        <div class="toolbar">
          <label>Workspace<input id="workspace" aria-label="Workspace path"></label>
          <label>Session<input id="session" aria-label="Session ID"></label>
          <label>Memory file<select id="archive"></select></label>
          <label>Semantic status<select id="semantic-filter"><option value="all">All statuses</option><option>active</option><option>superseded</option><option>stale</option><option>contradicted</option><option>downgraded</option></select></label>
        </div>
        <div class="card scroll" id="vault"></div>
        <section class="card"><h3>Semantic changelog</h3><div id="changelog"></div></section>
      </section>
      <section data-panel="config" hidden>
        <div class="card">
          <h2>Configuration</h2>
          <label>Settings scope<select id="config-scope"><option value="workspace">Workspace</option><option value="global">Global</option></select></label>
          <form id="config-form"></form>
          <div class="toolbar"><button class="action primary" type="submit" form="config-form">Save settings</button><button class="action" id="test-connection" type="button">Test connection</button></div>
          <p id="config-result" role="status"></p>
        </div>
      </section>
      <section data-panel="runtime" hidden>
        <div class="toolbar"><button class="action primary" id="verify">Verify memory</button><button class="action" id="drain">Drain queue</button></div>
        <div class="grid"><article class="card"><h2>Scheduler state</h2><pre id="runtime-state"></pre></article><article class="card"><h2>Telemetry</h2><pre id="telemetry"></pre></article></div>
      </section>
    </main>
  </div>
  <script type="module" src="/app.js"></script>
</body>
</html>`;
