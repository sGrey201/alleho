import assert from "node:assert/strict";
import test from "node:test";
import { passageText } from "./embeddings";
import { rubricIndexText } from "./glosses";

test("passage text keeps the path and both glosses", () => {
  const text = passageText("Rectum, hemorrhoids, warmth", "Hemorrhoids from warmth.", "Геморрой от тепла.");
  assert.equal(text, "passage: Rectum, hemorrhoids, warmth\nHemorrhoids from warmth.\nГеморрой от тепла.");
});

test("index text includes the Russian gloss", () => {
  const text = rubricIndexText("Mind, weeping", "Mind: weeping.", "Психика: плач.");
  assert.match(text, /weeping/);
  assert.match(text, /плач/);
});
