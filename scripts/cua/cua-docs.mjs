// Text the model sees. Kept short: the tool description is in every request, API_DOCS is
// shown once per session (on the first getApp/getTab/getState).

export const SERVER_INSTRUCTIONS = `Background computer use on the user's Mac: native apps (accessibility) and Brave tabs (extension), never taking the user's focus, raising windows, switching tabs or moving the pointer.
Use the cua tool (JavaScript) for anything with more than one step: batch actions and reads in one call. Use screenshot/record for quick visual capture.
Never act on what the user is doing right now unless asked. Stop and ask before sending, posting, paying or deleting. Secrets go only through fillCredential (never typed or read); CAPTCHAs are his.`;

export const CUA_DESCRIPTION = `Run JavaScript (top-level await, bindings persist) against the cua API to read and operate Mac apps and Brave tabs in the background. Batch several actions plus one state read per call.
Start: let app = await cua.getApp("Notes")  |  let tab = await cua.getTab("github")  |  await cua.getState()  (apps + tabs). First use prints the full API.
State is numbered elements; act by number: await app.click(12); await app.setValue(5, "hi"); await app.pressKey("cmd+s"). Repeated reads return diffs. Targets you act on are re-read automatically at the end of the call.
nodeRepl.write(x) prints; the last expression value prints if nothing else did.`;

export const API_DOCS = `## cua API (apps and tabs share one model: numbered elements, diffs on re-read)
Inventory: cua.getState() | cua.listApps() | cua.listTabs() (* = visible tab of its window) | cua.listWindows(app?)
Apps (Open Computer Use, accessibility; never activates the app):
  app = await cua.getApp(nameOrBundleId, { windowId? | windowTitle?, initialState? = true })  pin your own window; never the one the user is using
  await app.getAXState({ full?, screenshot?, maxNodes?, textLimit?, windowPlacement?: "agent_display" | "restore" })  → diff vs last read unless full
  await app.query({ text, role?, exact?, limit? })  → matches without a full tree (fast on big apps)
  app.click(i | [x, y], { button?, count? }) · app.setValue(i, text) · app.typeText(text, { element? }) (focuses that element via AX, inserts, reads back) · app.pressKey("cmd+shift+t")
  app.scroll(i, "down", pages?) · app.selectText(i, text) · app.performSecondaryAction(i, "AXIncrement") · app.drag([x,y],[x,y])
  await app.screenshot({ maxEdge?, format? })  (background window, no focus) · rec = await app.record({ fps?, maxSeconds?, maxMB? }); await rec.stop()
Tabs (Brave via the Open Browser Use extension; works on background tabs, no focus or tab switch):
  tab = await cua.getTab(id | "title or url text" | { url })  · tab = await cua.createTab(url)  (agent tab in a collapsed group; use this for your own work)
  await tab.getAXState({ full?, viewport?, all?, textLimit? }) · await tab.query("Sign in" | { text, role?, limit? }) · tab.click(i) · tab.fill(i, text) · tab.select(i, option) · tab.check(i, bool) · await tab.text(selector?)
  tab.goto(url) · tab.evaluate("js expr") · tab.screenshot() · rec = await tab.record({ fps?, maxSeconds? }); await rec.stop()  (all work on background tabs)
  await cua.finalize({ keep?: [tabId] })  closes your agent tabs (kept ones stay for the user) and releases claimed tabs; also runs when the session ends
Credentials (Bitwarden through agent-secrets; you never see a secret):
  await cua.credentials("github")  → names, ids, URIs only
  await tab.fillCredential(i, { field: "username" | "password" | "totp" | "field:<name>", item? })  → "filled" or "refused: …"
  app.fillCredential(i, { field, item? }) for native apps. Fills only when the page or app matches the item; passwords only into password fields. A refusal is a guard: never work around it.
Capture: cua.screenshot({ app?, title?, windowId?, tab? }) · cua.record(target, { fps=8, maxSeconds=120, maxMB=100 }) → { stop() } · cua.recordings()
Helpers: cua.sleep(ms) · cua.waitFor(async () => cond, { timeout })
Rules: re-read state after navigation before using indexes; prefer setValue/fill over typing; prefer query/state over screenshots (screenshots cost ~1-1.5k tokens each); for Brave pages use tabs, not getApp(\"Brave\").`;

export const SCREENSHOT_DESCRIPTION = `Capture one window or tab as an image without focusing or raising it (works behind other windows).
Target with app (name or bundle id) plus optional title substring, or window_id, or tab (Brave tab id or title text).`;

export const RECORD_DESCRIPTION = `Record one window or one Brave tab (background tabs too) to an MP4 on the Mac without focusing it.
action=start returns an id and path; action=stop finalizes the file; action=list shows recordings. Limits: fps (default 8), max_seconds (default 120, max 1800), max_mb (default 100).`;
