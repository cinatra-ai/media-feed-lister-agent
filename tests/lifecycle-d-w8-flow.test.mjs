// W8 (cinatra#3096) item 16 — the feed lister's count and window as fields the person sets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const start = oas.$referenced_components.start;

test("(16) the count and the window are fields the person sets", () => {
  const hidden = start.metadata.cinatra.hidden ?? [];
  for (const field of ["latestCount", "filterMode", "dateFrom", "dateTo"]) {
    assert.ok(!hidden.includes(field), `${field} is still hidden from the person`);
    const declared = start.inputs.find((i) => i.title === field);
    assert.ok(declared, `the form does not carry ${field}`);
    assert.ok(declared.description, `${field} is shown without saying what it does`);
    assert.notEqual(declared.default, undefined, `${field} has no default, so a run cannot omit it`);
  }
});

test("(16) the address, the count and the window are what the form draws", () => {
  assert.deepEqual(start.metadata.cinatra.required, ["url", "latestCount", "filterMode", "dateFrom", "dateTo"]);
});

// The step's tool offer (cinatra-ai/cinatra#6431). A model step that declares no tool list is offered
// the whole toolbox at run time. Each model step declares exactly the tools it uses: an empty list
// means the step is offered no tool at all, the skill tools included, so a step that reads a skill
// names the skill kinds.
const OFFER_STEP_IDS = ["list"];
const OFFER_FLOW = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const OFFER_PKG = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
// The run's built-in tool kinds a list may name (STEP_BUILTIN_TOOL_TYPES in the application).
const OFFER_BUILTIN_KINDS = ["shell", "container_skills", "web_search", "sandbox_execution"];
const OFFER_SKILL_KINDS = ["shell", "container_skills"];
const OFFER_TEMPLATE = /\{\{[\s\S]*?\}\}|\{#[\s\S]*?#\}/g;
// A call to a name with an underscore that is neither a built-in kind nor a consumed primitive.
const OFFER_CALL = /\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\(/g;
// The names to look for come from the built-in kinds and the consumed primitives, not from a shape pattern,
// so a built-in kind without an underscore (shell) is found too.
const offerKnownTools = () => [...new Set([...OFFER_BUILTIN_KINDS, ...offerConsumed])];
const offerUnknownCalls = (step) => {
  const out = new Set();
  for (const raw of offerStrings(step.data ?? {})) {
    for (const m of raw.replace(OFFER_TEMPLATE, " ").matchAll(OFFER_CALL)) {
      if (!offerKnownTools().includes(m[1])) out.add(m[1]);
    }
  }
  return [...out];
};
const offerStrings = (v, out = []) => {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) offerStrings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) offerStrings(x, out);
  return out;
};
// Every model step (an ApiNode that calls the model bridge), found at any depth.
const offerModelSteps = (node, found = new Map()) => {
  if (Array.isArray(node)) for (const x of node) offerModelSteps(x, found);
  else if (node && typeof node === "object") {
    if (node.component_type === "ApiNode" && typeof node.url === "string" && node.url.endsWith("/api/llm-bridge")) {
      found.set(node.id, node);
    }
    for (const v of Object.values(node)) offerModelSteps(v, found);
  }
  return found;
};
// The tools a step's call names: functions its text calls (template slots left out) and the toolboxes it attaches.
const offerToolsNamed = (step) => {
  const names = new Set();
  for (const raw of offerStrings(step.data ?? {})) {
    const text = raw.replace(OFFER_TEMPLATE, " ");
    for (const known of offerKnownTools()) if (new RegExp(`\\b${known}\\(`).test(text)) names.add(known);
  }
  for (const id of step.data?.toolbox_ids ?? []) names.add(id);
  if (typeof step.data?.tool === "string") names.add(step.data.tool);
  return [...names];
};
const offerReadsASkill = (OFFER_PKG.cinatra.dependencies ?? []).some((d) => d.kind === "skill");
const offerConsumed = (OFFER_PKG.cinatra.consumes ?? []).map((c) => c.primitive);

test("every model step declares the tools it may use, in the form the run reads, and the list is exactly the tools it uses (red: a model step with no list, a list that holds a tool the step does not use or misses one it uses or the skill kinds, a duplicate, a blank, a name with a space or a capital, a tool the package does not consume)", () => {
  const steps = offerModelSteps(OFFER_FLOW);
  assert.deepEqual([...steps.keys()].sort(), OFFER_STEP_IDS);
  for (const [id, step] of steps) {
    const cinatra = step.metadata?.cinatra ?? {};
    assert.ok(Object.hasOwn(cinatra, "tools"), `${id} declares metadata.cinatra.tools`);
    const list = cinatra.tools;
    assert.ok(Array.isArray(list), `${id}: the list is a list`);
    for (const name of list) {
      assert.equal(typeof name, "string", `${id}: an entry is text`);
      assert.notEqual(name.trim(), "", `${id}: an entry is not blank`);
      assert.ok(!/\s/.test(name), `${id}: ${name} holds no space`);
      assert.equal(name, name.toLowerCase(), `${id}: ${name} is lower case`);
    }
    assert.equal(new Set(list).size, list.length, `${id}: no name twice`);
    assert.deepEqual(offerUnknownCalls(step), [], `${id}: its text calls a tool that is neither a built-in kind nor consumed`);
    const wanted = [...offerToolsNamed(step), ...(offerReadsASkill ? OFFER_SKILL_KINDS : [])];
    assert.deepEqual([...list].sort(), [...new Set(wanted)].sort(), `${id}: the list is exactly the tools it uses`);
    for (const name of list) {
      assert.ok(
        OFFER_BUILTIN_KINDS.includes(name) || offerConsumed.includes(name),
        `${id}: ${name} is neither a built-in kind nor a primitive the package consumes`,
      );
    }
  }
});

test("a built-in kind without an underscore is found in a step's text: a made-up step that calls shell(...) must list shell", () => {
  const madeUp = { data: { system: "Read the skill with shell({ command: \"cat SKILL.md\" }) first, then answer.", user: "Do it for {{ shell(x) }}." } };
  assert.deepEqual(offerToolsNamed(madeUp), ["shell"]);
  assert.notDeepEqual([], offerToolsNamed(madeUp), "a step that calls shell(...) with an empty list would pass");
  assert.deepEqual(offerToolsNamed({ data: { system: "No call here, only the word shell." } }), []);
});

test("the list step is offered exactly the two feed tools: no skill, no toolbox, and both tools consumed by the package", () => {
  const step = offerModelSteps(OFFER_FLOW).get("list");
  assert.deepEqual(step.metadata.cinatra.tools, ["media_feed_podcast_list", "media_feed_youtube_list"]);
  assert.ok(!Object.hasOwn(step.metadata.cinatra, "toolboxes"));
  assert.ok(!Object.hasOwn(step.data, "toolbox_ids"));
  assert.equal(offerReadsASkill, false);
  assert.deepEqual([...offerConsumed].sort(), ["media_feed_podcast_list", "media_feed_youtube_list"]);
  assert.ok(
    OFFER_PKG.cinatra.dependencies.some((d) => d.kind === "connector" && d.packageName === "@cinatra-ai/media-feeds-connector"),
    "the package depends on the connector that serves the two tools",
  );
});
