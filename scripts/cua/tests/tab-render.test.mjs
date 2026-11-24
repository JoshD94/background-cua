import test from "node:test";
import assert from "node:assert/strict";
import { renderTabSnapshot } from "../cua-api.mjs";
import { diffStates } from "../tree-diff.mjs";

const snap = {
  url: "https://example.com/inbox", title: "Inbox", visibility: "hidden", hasFocus: false,
  text: "Inbox  3 unread\nHello world",
  elements: [
    { index: 0, tag: "a", label: "Home", href: "https://example.com/", visible: true },
    { index: 1, tag: "input", type: "text", label: "Search", value: "", visible: true },
    { index: 2, tag: "input", type: "checkbox", label: "Select all", checked: false, visible: true },
    { index: 3, tag: "button", label: "Archive", visible: false },
  ],
};

test("tab snapshot renders as numbered elements in the app format", () => {
  const text = renderTabSnapshot(7, snap);
  assert.equal(text, [
    'Tab 7 "Inbox" https://example.com/inbox [hidden]',
    "Text: Inbox 3 unread Hello world",
    '0 link "Home" → /',
    '1 textbox "Search"',
    '2 checkbox "Select all" unchecked',
    '3 button "Archive" (hidden)',
  ].join("\n"));
});

test("tab diffs work like app diffs", () => {
  const a = renderTabSnapshot(7, snap);
  const b = renderTabSnapshot(7, { ...snap, elements: snap.elements.map(e => e.index === 2 ? { ...e, checked: true } : e) });
  const d = diffStates(a, b);
  assert.match(d.text, /~ 2 checkbox "Select all" checked/);
  assert.doesNotMatch(d.text, /Archive/);
});
