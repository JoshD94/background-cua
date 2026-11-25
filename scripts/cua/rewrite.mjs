const BLOCK_OWNERS = new Set(["if", "for", "while", "switch", "catch", "with", "await"]);
const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const REGEX_AFTER_PUNCT = new Set([..."(,=:[!&|?{};+-*%<>~^"]);
const WORD = /[A-Za-z0-9_$]/;

export const RETURN_SLOT = "__cuaReturn";
const AsyncFunction = (async () => {}).constructor;

function compiles(code) {
  try { new AsyncFunction(code); return true; } catch { return false; }
}

function skipString(code, i) {
  const quote = code[i];
  for (i++; i < code.length; i++) {
    if (code[i] === "\\") i++;
    else if (code[i] === quote || code[i] === "\n") return i + 1;
  }
  return i;
}

function skipTemplate(code, i) {
  for (; i < code.length; i++) {
    if (code[i] === "\\") i++;
    else if (code[i] === "`") return { end: i + 1, open: false };
    else if (code[i] === "$" && code[i + 1] === "{") return { end: i + 2, open: true };
  }
  return { end: i, open: false };
}

function skipRegex(code, i) {
  let inClass = false;
  for (i++; i < code.length; i++) {
    const c = code[i];
    if (c === "\\") i++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) { i++; break; }
    else if (c === "\n") return i;
  }
  while (i < code.length && WORD.test(code[i])) i++;
  return i;
}

function nextSignificant(code, i, blank = /[ \t\r]/) {
  for (; i < code.length; i++) {
    if (code[i] === "/" && code[i + 1] === "/") { const nl = code.indexOf("\n", i); return { char: "\n", at: nl < 0 ? code.length : nl }; }
    if (!blank.test(code[i])) return { char: code[i], at: i };
  }
  return { char: "", at: code.length };
}

function scan(code) {
  const edits = [];
  const catches = [];
  const stack = [];
  let fnDepth = 0, prev = null, prevWord = null, closedOwner = null, newline = false, returns = false;
  for (let i = 0; i < code.length;) {
    const c = code[i];
    if (c === "\n") { newline = true; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === "/" && code[i + 1] === "/") { const nl = code.indexOf("\n", i); i = nl < 0 ? code.length : nl; continue; }
    if (c === "/" && code[i + 1] === "*") { const end = code.indexOf("*/", i + 2); i = end < 0 ? code.length : end + 2; continue; }
    if (c === "'" || c === "\"") { i = skipString(code, i); prev = "str"; prevWord = null; newline = false; continue; }
    if (c === "`") {
      const t = skipTemplate(code, i + 1);
      if (t.open) stack.push({ ch: "${", fn: false });
      i = t.end; prev = "str"; prevWord = null; newline = false; continue;
    }
    if (c === "/" && (prev === null || REGEX_AFTER_PUNCT.has(prev) || prev === "=>" || REGEX_AFTER_WORD.has(prevWord))) {
      i = skipRegex(code, i); prev = "re"; prevWord = null; newline = false; continue;
    }
    if (WORD.test(c)) {
      let j = i;
      while (j < code.length && WORD.test(code[j])) j++;
      const word = code.slice(i, j);
      const member = prev === "." || prev === "?.";
      const statementStart = prev === null || prev === ";" || prev === "}" || newline;
      if (!member && stack.length === 0 && statementStart && (word === "const" || word === "let")) {
        const next = nextSignificant(code, j, /\s/);
        if (/[A-Za-z_$[{]/.test(next.char)) edits.push({ at: i, length: word.length, text: "var" });
      }
      if (!member && fnDepth === 0 && word === "return") {
        const next = nextSignificant(code, j);
        const bare = next.char === "" || next.char === "\n" || next.char === ";" || next.char === "}";
        edits.push({ at: i, length: word.length, text: bare ? `throw ${RETURN_SLOT} = void 0` : `throw ${RETURN_SLOT} =` });
        returns = true;
      }
      if (!member && fnDepth === 0 && word === "catch") catches.push(i);
      prev = word; prevWord = word; newline = false; i = j; continue;
    }
    if (c === "=" && code[i + 1] === ">") { prev = "=>"; prevWord = null; newline = false; i += 2; continue; }
    if (c === "?" && code[i + 1] === "." && !/[0-9]/.test(code[i + 2] ?? "")) { prev = "?."; prevWord = null; newline = false; i += 2; continue; }
    if (c === "(" || c === "[") stack.push({ ch: c, fn: false, owner: c === "(" ? prevWord : null });
    else if (c === "{") {
      const fn = prev === "=>" || (prev === ")" && closedOwner !== null && !BLOCK_OWNERS.has(closedOwner));
      stack.push({ ch: c, fn });
      if (fn) fnDepth++;
    } else if (c === ")" || c === "]" || c === "}") {
      const frame = stack.pop();
      if (frame?.fn) fnDepth--;
      if (c === ")") closedOwner = frame?.owner ?? null;
      if (c === "}" && frame?.ch === "${") {
        const t = skipTemplate(code, i + 1);
        if (t.open) stack.push({ ch: "${", fn: false });
        i = t.end; prev = "str"; prevWord = null; newline = false; continue;
      }
    }
    prev = c; prevWord = null; newline = false; i++;
  }
  if (returns) {
    for (const at of catches) {
      const rest = code.slice(at);
      const named = /^catch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\{/.exec(rest);
      if (named) { edits.push({ at: at + named[0].length, length: 0, text: ` if (${named[1]} === ${RETURN_SLOT}) throw ${named[1]};` }); continue; }
      const bare = /^catch\s*\{/.exec(rest);
      if (bare) edits.push({ at, length: bare[0].length, text: `catch (__cuaCaught) { if (__cuaCaught === ${RETURN_SLOT}) throw __cuaCaught;` });
    }
  }
  return { edits, returns };
}

export function rewriteTopLevel(code) {
  const { edits } = scan(code);
  if (!edits.length) return code;
  let out = "", from = 0;
  for (const edit of edits.sort((x, y) => x.at - y.at)) {
    out += code.slice(from, edit.at) + edit.text;
    from = edit.at + edit.length;
  }
  out += code.slice(from);
  return compiles(out) ? out : code;
}

export function awaitHint(code, error) {
  if (!/\bawait\b/.test(code) || !/SyntaxError|await is only valid|Unexpected/.test(`${error?.name} ${error?.message}`)) return null;
  try { new AsyncFunction(code); return null; }
  catch (compileError) {
    if (!/await is only valid/.test(compileError.message)) return null;
    return "Hint: await only works at the top level or inside an async function; mark the callback async (async x => …) or use a for…of loop.";
  }
}
