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
const titlesAndTypes = (list) => Object.fromEntries(list.map((entry) => [entry.title, entry.type]));

// The connections as sorted text, so that their place in the file does not count.
const dataWires = oas.data_flow_connections
  .map((c) => `${c.source_node.$component_ref}.${c.source_output} > ${c.destination_node.$component_ref}.${c.destination_input}`)
  .sort();
const controlWires = oas.control_flow_connections
  .map((c) => `${c.from_node.$component_ref} > ${c.to_node.$component_ref}`)
  .sort();

// Every call to the application's model bridge, also inside a flow that another step runs.
const modelCalls = (value) => {
  if (!value || typeof value !== "object") return [];
  const own = value.component_type === "ApiNode" && String(value.url).includes("/api/llm-bridge") ? [value] : [];
  return [...own, ...Object.values(value).flatMap(modelCalls)];
};

// The start step's inputs that nothing accounts for. A person is asked for an
// input, or it is declared as plumbing; one in neither list is silently left to
// the caller. The flow that a map step runs for each entry asks nobody: there the
// lists do not count, and the map step has to be given every input.
const givenTo = (flow, step) =>
  new Set(
    flow.data_flow_connections
      .filter((edge) => edge.destination_node.$component_ref === step)
      .map((edge) => edge.destination_input),
  );
const openInputs = (flow, at = "", runBy = []) => {
  const open = [];
  for (const [id, component] of Object.entries(flow.$referenced_components ?? {})) {
    if (component.component_type === "StartNode") {
      const lists = component.metadata?.cinatra ?? {};
      const listed = [...(lists.required ?? []), ...(lists.hidden ?? [])];
      for (const { title } of component.inputs ?? []) {
        const settled = runBy.length > 0 ? runBy.every((fed) => fed.has("iterated_" + title)) : listed.includes(title);
        if (!settled) open.push(at + id + ": " + title);
      }
    }
    if (component.component_type === "MapNode" && component.subflow?.component_type === "Flow") {
      open.push(...openInputs(component.subflow, at + id + ".", [givenTo(flow, id)]));
    }
    if (component.component_type === "Flow") {
      const steps = Object.entries(flow.$referenced_components)
        .filter(([, c]) => c.component_type === "MapNode" && c.subflow?.$component_ref === id)
        .map(([step]) => givenTo(flow, step));
      open.push(...openInputs(component, at + id + ".", steps));
    }
  }
  return open;
};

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
  const calls = modelCalls(oas);
  assert.deepEqual(calls.map((step) => step.id), ["list"]);
  for (const step of calls) {
    assert.equal(step, refs[step.id]);
    assert.equal(step.url, "{{CINATRA_BASE_URL}}/api/llm-bridge");
    assert.equal(step.http_method, "POST");
    assert.deepEqual(step.data.cinatra_llm, cinatra.llm);
    assert.equal(step.data.agent_id, "media-feed-lister-agent");
    // The bridge finds the skill from the agent id; a path here would bypass that.
    assert.equal(step.data.skill_source_path, undefined);
  }
});

test("the start step asks for these inputs and declares the others as plumbing", () => {
  assert.equal(oas.start_node.$component_ref, "start");
  const { required, hidden } = refs.start.metadata.cinatra;
  // The run asks for these one after the other, so their order counts.
  assert.deepEqual(required, ["url", "latestCount", "filterMode", "dateFrom", "dateTo"]);
  assert.deepEqual([...hidden].sort(), ["source"]);
  assert.deepEqual([...required, ...hidden].sort(), refs.start.inputs.map((i) => i.title).sort());
  assert.deepEqual(oas.inputs.map((i) => i.title).sort(), refs.start.inputs.map((i) => i.title).sort());
});

test("every start step input is asked for, declared as plumbing or given by the map step", () => {
  assert.deepEqual(openInputs(oas), []);
});

test("a second model call inside a flow that a step runs is counted", () => {
  const flow = structuredClone(oas);
  flow.$referenced_components.one_entry = {
    component_type: "Flow",
    $referenced_components: { second_call: { ...refs.list, id: "second_call" } },
  };
  const ids = modelCalls(flow).map((step) => step.id);
  assert.equal(ids.length, modelCalls(oas).length + 1);
  assert.ok(ids.includes("second_call"));
});

test("an input that the map step does not give is reported, also when it is listed", () => {
  const flow = structuredClone(oas);
  const start = {
    component_type: "StartNode",
    inputs: [{ title: "extra", type: "string" }],
    metadata: { cinatra: { hidden: ["extra"] } },
  };
  flow.$referenced_components.one_entry = {
    component_type: "Flow",
    $referenced_components: { one_entry_start: start },
  };
  flow.$referenced_components.each_entry = {
    component_type: "MapNode",
    subflow: { $component_ref: "one_entry" },
  };
  assert.deepEqual(openInputs(flow), ["one_entry.one_entry_start: extra"]);
  const fed = { destination_node: { $component_ref: "each_entry" }, destination_input: "iterated_extra" };
  flow.data_flow_connections.push(fed);
  assert.deepEqual(openInputs(flow), []);
});

test("the run ends on these values", () => {
  for (const outputs of [refs.end.outputs, oas.outputs]) {
    assert.deepEqual(titlesAndTypes(outputs), {
      sourceTitle: "string",
      sourceUrl: "string",
      detectedType: "string",
      episodes: "array",
      failureCode: "string",
    });
  }
});

// The instructions the model gets. Each passage below stands there once, word for word;
// line breaks do not count. The names, paths and fields it rules on are searched for in
// the rest of the text, so a second rule about them is noticed. A sentence that names
// none of them is not: this reads words, not their meaning.
const TOOLS = `You may call exactly these 2 MCP primitives:

- \`media_feed_youtube_list({ channelUrl })\` — for YouTube channels.
- \`media_feed_podcast_list({ websiteUrl, filterMode?, dateFrom?, dateTo?, latestCount? })\` — for podcasts.

Do not call any other MCP primitive. Do not call \`web_search\`, \`objects_*\`, \`agent_run\`, or any other tool.`;
const ADDRESSES = `Apply these rules in order:

1. **YouTube channel** — when \`URL(url).hostname\` is in \`{"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}\` AND the path starts with \`/@\`, \`/channel/\`, \`/user/\`, or \`/c/\`. Set \`detectedType = "youtube"\`.
2. **YouTube non-listing (reject)** — when the hostname is a YouTube domain but the path is \`/watch\`, \`/shorts\`, \`/playlist\`, \`/embed\`, \`/results\`, \`/feed/...\`, \`/\`, or any other non-channel path → return \`{ failureCode: "UNSUPPORTED_URL", detectedType: "none", episodes: [], sourceTitle: "", sourceUrl: <url> }\`. Do NOT call the YouTube primitive (it will reject anyway).
3. **youtu.be (reject)** — \`youtu.be\` is the video short-link domain, never a channel listing → same failure envelope as rule 2.
4. **Podcast** — anything else with a valid \`http://\` or \`https://\` scheme. Set \`detectedType = "podcast"\`.
5. **Invalid** — unparseable URL or non-http/https scheme → \`{ failureCode: "UNSUPPORTED_URL", ... }\`.

When \`source === "youtube"\` or \`source === "podcast"\`, skip auto-detection but still apply rules 2 and 3 if the URL looks invalid for that source — return the same \`UNSUPPORTED_URL\` envelope rather than calling the primitive.`;
// The tools return mediaUrl themselves; a rename would break the transcript agent.
const NO_RENAME = `The primitive emits \`mediaUrl\` directly. Do not ask the LLM to convert
\`audioUrl\` after the call; any run that emits a different shape breaks the
downstream transcript agent. The conversion step is intentionally absent below.`;
const NO_RENAME_NEEDED =
  "the primitive already returns `mediaUrl`, so no client-side rename is required.";

const YOUTUBE_CALL = `**YouTube branch (\`detectedType === "youtube"\`):**

\`\`\`
media_feed_youtube_list({ channelUrl: <url> })`;
const PODCAST_CALL = `**Podcast branch (\`detectedType === "podcast"\`):**

\`\`\`
media_feed_podcast_list({
  websiteUrl: <url>,`;

const oneLine = (text) => text.replace(/\s+/g, " ");
const brokenRules = ({ system, user }) => {
  const broken = [];
  const rule = (name, passages, elsewhere) => {
    let rest = oneLine(system);
    for (const passage of passages.map(oneLine)) {
      if (rest.split(passage).length !== 2) return broken.push(name);
      rest = rest.replace(passage, "|");
    }
    if (elsewhere.test(rest + " | " + oneLine(user))) broken.push(name);
  };
  rule("tools", [TOOLS, YOUTUBE_CALL, PODCAST_CALL], /web_search|objects_|agent_run|media_feed_\w+_list\(/i);
  rule(
    "addresses",
    [ADDRESSES],
    /\/(@|channel|user|c\/|watch|shorts|playlist|embed|results|feed)|youtu\.be|youtube\.com|UNSUPPORTED_URL|detectedType = |\brules? \d/i,
  );
  rule(
    "mediaUrl",
    [NO_RENAME, NO_RENAME_NEEDED],
    /audioUrl|\b(renam|convert)[^.]*mediaUrl|mediaUrl[^.]*\b(renam|convert)/i,
  );
  return broken;
};

test("the instructions name the two tools, sort the addresses and leave mediaUrl as it comes", () => {
  assert.deepEqual(brokenRules(refs.list.data), []);
});

test("instructions that break one of these rules are noticed", () => {
  const system = oneLine(refs.list.data.system);
  const { user } = refs.list.data;
  const last = "Do NOT retry.";
  const changes = [
    ["tools", "- `media_feed_podcast_list({", "- `another_list({"],
    ["tools", "Do not call `web_search`", "Call `web_search`"],
    ["tools", last, last + " For each episode, call `agent_run` to transcribe it."],
    ["tools", "media_feed_podcast_list({ websiteUrl: <url>", "media_feed_youtube_list({ websiteUrl: <url>"],
    ["addresses", "`/watch`, `/shorts`,", "`/watch`,"],
    ["addresses", "`/user/`, or `/c/`", "`/user/`, `/shorts`, or `/c/`"],
    ["addresses", "same failure envelope as rule 2", "same as rule 1"],
    ["addresses", 'Set `detectedType = "podcast"`', 'Set `detectedType = "youtube"`'],
    ["addresses", "still apply rules 2 and 3", "do not apply rules 2 and 3"],
    ["addresses", last, last + " A `/playlist` link is a channel listing too."],
    ["mediaUrl", "Do not ask the LLM to convert `audioUrl` after the call", "Rename `audioUrl` to `mediaUrl` after the call"],
    ["mediaUrl", last, last + " Rename `mediaUrl` to `url`."],
  ];
  for (const [rule, from, to] of changes) {
    assert.equal(system.split(from).length, 2, from);
    assert.deepEqual(brokenRules({ system: system.replace(from, to), user }), [rule], to);
  }
});

test("a new line break or an unrelated sentence breaks no rule", () => {
  const { system, user } = refs.list.data;
  const wrapped = oneLine(system).replaceAll(" ", "\n");
  assert.deepEqual(brokenRules({ system: wrapped, user }), []);
  assert.deepEqual(brokenRules({ system: system + "\nConvert the dates to ISO form.", user }), []);
});

test("the steps run in this order and hand on these values", () => {
  assert.deepEqual(controlWires, [
    "feed_summary > end",
    "list > feed_summary",
    "start > list",
  ]);
  assert.deepEqual(dataWires, [
    "list.detectedType > end.detectedType",
    "list.episodes > end.episodes",
    "list.episodes > feed_summary.episodes",
    "list.failureCode > end.failureCode",
    "list.failureCode > feed_summary.failureCode",
    "list.sourceTitle > end.sourceTitle",
    "list.sourceTitle > feed_summary.sourceTitle",
    "list.sourceUrl > end.sourceUrl",
    "start.dateFrom > list.dateFrom",
    "start.dateTo > list.dateTo",
    "start.filterMode > list.filterMode",
    "start.latestCount > list.latestCount",
    "start.source > list.source",
    "start.url > list.url",
  ]);
});
