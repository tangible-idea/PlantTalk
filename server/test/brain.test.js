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
