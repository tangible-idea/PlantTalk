import { test } from "node:test";
import assert from "node:assert/strict";
import { createPlanner, createPoeClient, extractJson, llmFromEnv, POE_BASE_URL, POE_DEFAULT_MODEL } from "../src/brain.js";

const plants = [
  { id: "basil", name: "바질", species: "바질", persona: "밝음" },
  { id: "moni", name: "모니", species: "몬스테라", persona: "느긋함" },
];

function fakeClient(text) {
  const calls = [];
  const reply = (req) => (calls.push(req), Promise.resolve({ stop_reason: "end_turn", content: [{ type: "text", text }] }));
  return { calls, messages: { create: reply }, beta: { messages: { create: reply } } };
}

test("POE_API_KEY 가 있으면 Poe 와 Poe 모델 이름을 쓴다", () => {
  const llm = llmFromEnv({ POE_API_KEY: "poe-test", ANTHROPIC_API_KEY: "x" });
  assert.equal(llm.poe, true);
  assert.equal(llm.model, POE_DEFAULT_MODEL);
  assert.equal(llmFromEnv({ POE_API_KEY: "poe-test", POE_MODEL: "claude-sonnet-4.6" }).model, "claude-sonnet-4.6");
  assert.equal(llmFromEnv({ ANTHROPIC_API_KEY: "x" }).poe, false);
});

test("Poe 응답은 코드 블록·앞뒤 말이 붙어 와도 JSON 만 꺼낸다", () => {
  assert.deepEqual(extractJson('```json\n{"replies": []}\n```'), { replies: [] });
  assert.deepEqual(extractJson('네! {"replies":[{"plant_id":"basil","text":"안녕"}]} 끝'), {
    replies: [{ plant_id: "basil", text: "안녕" }],
  });
  assert.throws(() => extractJson("몰라요"));
});

test("Poe 모드: 베타 기능 없이 messages.create 를 부르고, 모르는 식물·중복·빈 말은 거른다", async () => {
  const client = fakeClient(
    '```json\n{"replies":[{"plant_id":"basil","text":" 안녕! "},{"plant_id":"basil","text":"또"},{"plant_id":"ghost","text":"?"},{"plant_id":"moni","text":"  "}]}\n```',
  );
  const plan = createPlanner({ client, model: "claude-opus-4.7", poe: true });
  const out = await plan({ plants, readingsOf: () => [], chat: [], trigger: { type: "morning" } });
  assert.deepEqual(out, [{ plantId: "basil", text: "안녕!" }]);
  const req = client.calls[0];
  assert.equal(req.model, "claude-opus-4.7");
  assert.equal(req.betas, undefined);
  assert.equal(req.output_config, undefined);
  assert.match(req.system.at(-1).text, /JSON/);
});

test("Poe 클라이언트: OpenAI 형식으로 보내고 Anthropic 형식으로 돌려준다", async () => {
  const sent = [];
  const fakeFetch = async (url, init) => {
    sent.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: '{"replies":[]}' } }] }), { status: 200 });
  };
  const poe = createPoeClient("poe-test", { fetch: fakeFetch });
  const r = await poe.messages.create({
    model: "claude-opus-5.6",
    max_tokens: 100,
    system: [{ type: "text", text: "규칙" }, { type: "text", text: "식물들" }],
    messages: [{ role: "user", content: "안녕" }],
  });
  assert.equal(sent[0].url, `${POE_BASE_URL}/chat/completions`);
  assert.equal(sent[0].init.headers.Authorization, "Bearer poe-test");
  assert.deepEqual(sent[0].body.messages, [
    { role: "system", content: "규칙\n\n식물들" },
    { role: "user", content: "안녕" },
  ]);
  assert.deepEqual(r.content, [{ type: "text", text: '{"replies":[]}' }]);

  const bad = createPoeClient("x", { fetch: async () => new Response(JSON.stringify({ error: { message: "nope" } }), { status: 400 }) });
  await assert.rejects(bad.messages.create({ model: "m", max_tokens: 1, messages: [] }), /Poe 400: nope/);
});

const toolset = (run) => ({ definitions: [{ name: "get_weather", description: "날씨", input_schema: { type: "object", properties: {} } }], run });
const ask = { plants, readingsOf: () => [], chat: [], trigger: { type: "owner", text: "부산 날씨 어때?" } };

test("도구를 부르면 결과를 돌려주고 이어서 답을 받는다 (Anthropic)", async () => {
  const calls = [];
  const queue = [
    { stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "t1", name: "get_weather", input: { place: "부산" } }, { type: "tool_use", id: "t2", name: "get_weather", input: { place: "없는곳" } }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: '{"replies":[{"plant_id":"basil","text":"부산은 맑대"}]}' }] },
  ];
  const client = { beta: { messages: { create: async (req) => (calls.push(structuredClone(req)), queue.shift()) } } };
  const out = await createPlanner({ client })({
    ...ask,
    tools: toolset(async (_, { place }) => {
      if (place !== "부산") throw new Error("place not found");
      return "맑음 8°C";
    }),
  });
  assert.deepEqual(out, [{ plantId: "basil", text: "부산은 맑대" }]);
  assert.equal(calls[1].messages[1].content[0].signature, "s"); // thinking 블록은 그대로 돌려준다
  assert.deepEqual(calls[1].messages[2].content, [
    { type: "tool_result", tool_use_id: "t1", content: "맑음 8°C" },
    { type: "tool_result", tool_use_id: "t2", content: "place not found", is_error: true },
  ]);
});

test("도구만 계속 부르면 마지막에는 도구를 막는다", async () => {
  const calls = [];
  const client = {
    beta: {
      messages: {
        create: async (req) => {
          calls.push(req.tool_choice);
          return req.tool_choice
            ? { stop_reason: "end_turn", content: [{ type: "text", text: '{"replies":[]}' }] }
            : { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "get_weather", input: {} }] };
        },
      },
    },
  };
  await createPlanner({ client })({ ...ask, tools: toolset(async () => "맑음") });
  assert.deepEqual(calls, [undefined, undefined, undefined, undefined, { type: "none" }]);
});

test("Poe 에서도 도구 호출과 결과를 OpenAI 형식으로 주고받는다", async () => {
  const bodies = [];
  const answers = [
    { finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_weather", arguments: '{"place":"부산"}' } }] } },
    { finish_reason: "stop", message: { content: '{"replies":[{"plant_id":"moni","text":"맑대요…"}]}' } },
  ];
  const client = createPoeClient("k", {
    fetch: async (_, init) => (bodies.push(JSON.parse(init.body)), new Response(JSON.stringify({ choices: [answers.shift()] }))),
  });
  const out = await createPlanner({ client, poe: true })({ ...ask, tools: toolset(async (_, i) => `${i.place} 맑음`) });
  assert.deepEqual(out, [{ plantId: "moni", text: "맑대요…" }]);
  assert.equal(bodies[0].tools[0].function.name, "get_weather");
  assert.equal(bodies[0].tool_choice, "auto");
  assert.deepEqual(bodies[1].messages.slice(2), [
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_weather", arguments: '{"place":"부산"}' } }] },
    { role: "tool", tool_call_id: "c1", content: "부산 맑음" },
  ]);
});

test("먼저 말 걸 때 신호 수치를 넘기지 않는다", async () => {
  const client = fakeClient('{"replies":[]}');
  await createPlanner({ client })({ ...ask, trigger: { type: "touch", plantId: "basil" } });
  assert.doesNotMatch(client.calls[0].messages[0].content, /mV|signal|electrode/);
});
