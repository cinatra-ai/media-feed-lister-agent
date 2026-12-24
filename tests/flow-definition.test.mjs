// The definition this agent ships: which flow it is, which model it asks for,
// what its start step asks a person, where its model step calls, and what the
// run ends on. A change of the flow changes this file in the same pull request.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(join(root, "cinatra/oas.json"), "utf8"));
const refs = oas.$referenced_components;
const cinatra = oas.metadata.cinatra;
const titlesAndTypes = (list) => list.map((entry) => [entry.title, entry.type]);

test("the definition is an Agent Spec 26.1.0 flow that names this package", () => {
  assert.equal(oas.agentspec_version, "26.1.0");
  assert.equal(oas.component_type, "Flow");
  assert.equal(pkg.name, "@cinatra-ai/media-feed-lister-agent");
  assert.equal(cinatra.packageName, pkg.name);
});

test("the flow asks for this model and nothing else", () => {
  assert.deepEqual(cinatra.llm, { preferredProvider: "openai", preferredModel: "gpt-5.5" });
});

test("the flow declares no toolboxes", () => {
  assert.ok(!Object.hasOwn(cinatra, "toolboxes"), "metadata.cinatra.toolboxes is declared");
});

test("the flow declares no review screen", () => {
  assert.deepEqual(cinatra.hitlScreens, []);
});

test("the model step calls the application's model bridge under this agent's id and names no skill path", () => {
  const calls = Object.entries(refs).filter(([, c]) => c.component_type === "ApiNode");
  assert.deepEqual(calls.map(([id]) => id), ["list"]);
  for (const id of ["list"]) {
    const step = refs[id];
    assert.equal(step.id, id);
    assert.equal(step.url, "{{CINATRA_BASE_URL}}/api/llm-bridge");
    assert.equal(step.http_method, "POST");
    assert.equal(step.data.agent_id, "media-feed-lister-agent");
    // The bridge finds the skill from the agent id; a path here would bypass that.
    assert.equal(step.data.skill_source_path, undefined);
  }
});

test("the start step asks for these inputs and declares the others as plumbing", () => {
  const { required, hidden } = refs.start.metadata.cinatra;
  assert.deepEqual(required, ["url", "latestCount", "filterMode", "dateFrom", "dateTo"]);
  assert.deepEqual(hidden, ["source"]);
  assert.deepEqual([...required, ...hidden].sort(), refs.start.inputs.map((i) => i.title).sort());
});

// An input in neither list is never asked for: the run starts with whatever the
// caller passed. A flow among another flow's components is read the same way.
test("no start step leaves an input in neither list", () => {
  const forgotten = [];
  const visit = (components, at) => {
    for (const [id, component] of Object.entries(components ?? {})) {
      if (component.component_type === "StartNode") {
        const lists = component.metadata?.cinatra ?? {};
        const named = new Set([...(lists.required ?? []), ...(lists.hidden ?? [])]);
        for (const input of component.inputs ?? []) {
          if (!named.has(input.title)) forgotten.push(at + id + ": " + input.title);
        }
      }
      if (component.component_type === "Flow") visit(component.$referenced_components, at + id + ".");
    }
  };
  visit(refs, "");
  assert.deepEqual(forgotten, []);
});

test("the run ends on these values", () => {
  assert.deepEqual(titlesAndTypes(refs.end.outputs), [
    ["sourceTitle", "string"],
    ["sourceUrl", "string"],
    ["detectedType", "string"],
    ["episodes", "array"],
    ["failureCode", "string"],
  ]);
});

// The instructions are the list step's system text, read with the flow's description.
const instructions = [oas.description ?? "", refs.list.data.system ?? ""].join("\n\n");

test("the instructions name the two listing tools and forbid the web search", () => {
  assert.ok(instructions.includes("media_feed_youtube_list"));
  assert.ok(instructions.includes("media_feed_podcast_list"));
  assert.match(instructions, /Do not call.*web_search/i);
});

test("the instructions name the channel addresses that are accepted", () => {
  for (const part of ["/@", "/channel/", "/user/", "/c/"]) assert.ok(instructions.includes(part), part);
});

test("the instructions refuse other YouTube addresses with UNSUPPORTED_URL", () => {
  for (const part of ["/watch", "/shorts", "youtu.be"]) assert.ok(instructions.includes(part), part);
  assert.ok(instructions.includes("UNSUPPORTED_URL"));
});

// The tools return mediaUrl themselves. An instruction to rename audioUrl would
// let a run that keeps the tool's own shape break the transcript agent.
test("the instructions use mediaUrl and ask for no rename from audioUrl", () => {
  assert.ok(instructions.includes("mediaUrl"));
  assert.doesNotMatch(instructions, /"mediaUrl":\s*"<audioUrl>"/);
});
