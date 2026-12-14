import { inspect } from "node:util";
import { looseText, nearest } from "./elements.mjs";
import { imageSize, imagesOf, isLabel, isObject, pick, textOf } from "./util.mjs";

const matchLine = m => `${m.element_index ?? m.index} ${m.role ?? ""} ${JSON.stringify(m.title ?? m.text ?? m.value ?? m.description ?? "")}`.trim();

function indexArg(i) {
  if (!Number.isSafeInteger(i) || i < 0) throw new Error(`Pass an element number from the latest state or its label text, got ${i}`);
  return String(i);
}

export function createApps(ctx) {
  function bind(app, bindOptions = {}) {
    const target = { app };
    const pinned = { app, ...pick(bindOptions, [["windowId", "window_id"], ["windowTitle", "window_title"]]) };
    const key = `app:${app}:${bindOptions.windowId ?? bindOptions.windowTitle ?? ""}`;
    const captureTarget = (options = {}) => bindOptions.windowId !== undefined ? { window_id: bindOptions.windowId }
      : { app, ...((options.title ?? bindOptions.windowTitle) ? { title: options.title ?? bindOptions.windowTitle } : {}) };
    let binding;
    const act = async (tool, args) => {
      ctx.dirty.add(binding);
      return textOf(await ctx.ocu(tool, { ...target, ...args })) || "ok";
    };
    async function screenPoints(points) {
      const state = await ctx.ocu("get_app_state", { ...pinned, include_screenshot: true });
      const seen = ctx.shots.get(/(?:^|\n)window_id=(\d+)/.exec(textOf(state))?.[1]);
      const image = imagesOf(state)[0];
      const fresh = image && imageSize(Buffer.from(image.data, "base64"));
      if (!seen || !fresh) return points;
      return points.map(([x, y]) => [x * fresh.width / seen.width, y * fresh.height / seen.height]);
    }
    async function query(spec, exact, limit = spec.limit) {
      const parsed = JSON.parse(textOf(await ctx.ocu("query", { ...pinned, text: spec.text, role: spec.role, exact, limit, max_nodes: spec.maxNodes })));
      return parsed.matches ?? [];
    }
    async function index(i) {
      if (!isLabel(i)) return indexArg(i);
      const spec = typeof i === "string" ? { text: i } : i;
      for (const exact of [true, false]) {
        const matches = await query(spec, exact, 10);
        if (!matches.length) continue;
        const chosen = spec.nth !== undefined ? matches[spec.nth] : matches.length === 1 ? matches[0] : null;
        if (chosen) return String(chosen.element_index ?? chosen.index);
        throw new Error(`"${spec.text}" matches ${matches.length} elements: ${matches.slice(0, 6).map(matchLine).join("; ")}. Pass the number or { text, role, nth }`);
      }
      const words = [...new Set(looseText(spec.text).split(" ").filter(w => w.length >= 3))].slice(0, 3);
      const seen = new Map();
      for (const word of words) for (const m of await query({ ...spec, text: word }, false, 20).catch(() => [])) seen.set(m.element_index ?? m.index, m);
      const candidates = [...seen.values()];
      const labelsOf = m => [m.title, m.text, m.value, m.description];
      const same = candidates.filter(m => labelsOf(m).some(l => l && looseText(l) === looseText(spec.text)));
      if (same.length === 1 && spec.nth === undefined) return String(same[0].element_index ?? same[0].index);
      const near = nearest(candidates, spec.text, labelsOf).map(matchLine);
      throw new Error(`No element labeled "${spec.text}"${near.length ? `; similar: ${near.join("; ")}` : ""}; read the state or app.query("…")`);
    }
    binding = Object.freeze({
      kind: "app",
      name: app,
      [inspect.custom]: () => `[app ${app}]`,
      async getAXState(options = {}) {
        if (!isObject(options)) throw new Error("getAXState expects an options object");
        const args = { ...pinned, include_screenshot: Boolean(options.screenshot),
          ...pick(options, [["windowPlacement", "window_placement"], ["textLimit", "text_limit"], ["maxNodes", "max_tree_nodes"], ["maxDepth", "max_tree_depth"]]) };
        const result = await ctx.ocu("get_app_state", args);
        ctx.dirty.delete(binding);
        const shown = ctx.present(key, textOf(result), options);
        if (options.screenshot) await ctx.emitScreenshot(result, options);
        return shown;
      },
      async query(options = {}) {
        const spec = typeof options === "string" ? { text: options } : options;
        const matches = await query(spec, spec.exact);
        if (spec.emit === false) return matches;
        ctx.write(matches.map(matchLine).join("\n") || "(no matches)", "cua.query");
        return ctx.echo(matches);
      },
      async click(targetOrIndex, options = {}) {
        const point = Array.isArray(targetOrIndex) ? targetOrIndex
          : isObject(targetOrIndex) && !isLabel(targetOrIndex) ? [targetOrIndex.x, targetOrIndex.y] : null;
        let args;
        if (point) {
          const [[x, y]] = await screenPoints([point]);
          args = { x, y };
        } else args = { element_index: await index(targetOrIndex) };
        return act("click", { ...args, ...pick(options, [["button", "mouse_button"], ["count", "click_count"]]) });
      },
      setValue: async (i, value) => act("set_value", { element_index: await index(i), value: String(value) }),
      typeText: async (text, options = {}) => act("type_text", { text: String(text), ...(options.element !== undefined ? { element_index: await index(options.element) } : {}) }),
      pressKey: key => act("press_key", { key }),
      scroll: async (i, direction = "down", pages = 1) => act("scroll", { element_index: await index(i), direction, pages }),
      async drag(from, to) {
        const [[fromX, fromY], [toX, toY]] = await screenPoints([from, to]);
        return act("drag", { from_x: fromX, from_y: fromY, to_x: toX, to_y: toY });
      },
      selectText: async (i, text, options = {}) => act("select_text", { element_index: await index(i), text, ...pick(options, ["prefix", "suffix", "selection"]) }),
      performSecondaryAction: async (i, action) => act("perform_secondary_action", { element_index: await index(i), action }),
      screenshot: (options = {}) => ctx.capture(captureTarget(options), options),
      record: (options = {}) => ctx.recordWindow(captureTarget(options), options),
      async fillCredential(i, options = {}) {
        const element = Number(await index(i));
        ctx.dirty.add(binding);
        return ctx.host("fillAppCredential", { app, element, windowId: bindOptions.windowId, field: options.field ?? "password", item: await ctx.resolveItem(options.item) });
      },
    });
    return binding;
  }

  return {
    async getApp(app, options = {}) {
      if (typeof app !== "string" || !app.trim()) throw new Error("getApp needs an app name or bundle id");
      ctx.showDocs();
      const binding = bind(app, options);
      const pinned = options.windowId !== undefined || options.windowTitle !== undefined;
      if (options.initialState !== false || pinned) await binding.getAXState({ full: true, emit: options.initialState !== false });
      return binding;
    },
    async listApps(options = {}) {
      const lines = textOf(await ctx.ocu("list_apps", {})).split("\n").filter(Boolean);
      if (options.emit === false) return lines;
      ctx.write(lines.join("\n"), "cua.state");
      return ctx.echo(lines);
    },
    async listWindows(app, options = {}) {
      const text = textOf(await ctx.ocu("window_list", app ? { app } : {}));
      if (options.emit === false) return text;
      ctx.write(text, "cua.state");
      return ctx.echo(text);
    },
  };
}
