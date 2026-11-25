export const SERVER_INSTRUCTIONS = `Background computer use on the user's Mac: native apps (accessibility) and Brave tabs, never taking focus, raising windows, switching the user's tabs or moving the pointer.
Use the cua tool (JavaScript) and batch steps in one call. Stop and ask before sending, posting, paying or deleting. Secrets only through login/fillCredential; CAPTCHAs are the user's.`;

export const CUA_DESCRIPTION = `Run JavaScript (top-level await; bindings persist) with the cua API on Mac apps and Brave tabs in the background. Batch steps in one call; targets you act on are re-read at the end and returned as a diff.
var tab = await cua.open("https://…"); await tab.click("Sign in")  |  var app = await cua.getApp("Notes"). First use prints the API. nodeRepl.write(x) prints.`;

export const API_DOCS = `## cua API: numbered elements; re-reads are diffs (~ changed, + added, - removed, "Text +" new page text)
Tabs (Brave, background, no focus):
  tab = await cua.open(url, { state?=true, text?, shot? })  your own agent tab · cua.getTab(id | "title or url") for an existing one
  tab.click(i | "label") · tab.fill(i | "label", text) · tab.select(i | "label", option) · tab.check(i | "label", bool)
  await tab.login({ item? })  vault username + password (+ totp), then submit; reports what it did, never the secret
  await tab.read(selector?)  main text, paged · tab.query("text") · tab.getAXState({ viewport?, all? }) · tab.goto(url) · tab.evaluate(js) · tab.screenshot({ maxEdge? })
  await cua.finalize()  closes your agent tabs when done ({ keep: [id] } hands one to the user)
Apps (accessibility, never activates the app; Brave pages: use tabs):
  app = await cua.getApp("Notes", { windowId?, initialState? }) · app.query("Send") · app.getAXState({ windowPlacement?: "agent_display" | "restore" })
  app.click(i | "label" | [x, y]) · app.setValue(i, text) · app.typeText(text, { element? }) · app.pressKey("cmd+s") · app.scroll(i, "down") · app.screenshot()
Vault: cua.credentials("github") → names and ids · tab.fillCredential(i | "label", { field: "username" | "password" | "totp", item? }) · app.fillCredential(i, { field }). "refused: …" is a guard: never work around it.
Inventory: cua.listTabs() (* = a user's visible tab: hands off) · cua.listApps() · cua.listWindows(app?)
Capture: cua.screenshot({ app | windowId | tab }) · rec = await tab.record() or app.record(); await rec.stop()
Modules: await cua.use("forms") · cua.modules() · cua.saveModule(name, source) for reusable recipes (export default cua => ({ … }))
A label must match one element, otherwise the error lists the candidates. After navigation, re-read before using numbers.`;

export const SCREENSHOT_DESCRIPTION = `Capture one window or Brave tab as an image without focusing or raising it (covered windows and background tabs work). Target: app (+ title), window_id, or tab.`;

export const RECORD_DESCRIPTION = `Record one window or Brave tab (background tabs too) to an MP4 on the Mac without focusing it. start returns an id; stop finalizes; list shows recordings.`;
