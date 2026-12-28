// 식물 캐릭터의 대사를 만드는 부분 (인포그래픽의 Step 5: Character Application).
// 한 번의 Claude 호출로 "누가, 무슨 말을 할지"를 정해서 단체 채팅방처럼 여러 식물이 대화하게 한다.
import Anthropic from "@anthropic-ai/sdk";
import { STATUS_LABEL } from "./status.js";

const HISTORY_LENGTH = 30;

// Poe(poe.com) 로 Claude 를 부른다. 키: https://poe.com/api/keys
// 최신 모델(claude-sonnet-5.6 등)은 Poe 의 OpenAI 형식 주소(/v1/chat/completions)에서만 되고, Anthropic 형식(/v1/messages)은 4.x 까지만 받는다.
// JSON 형식 강제(response_format)는 Poe 가 무시하므로 프롬프트로 JSON 을 요청하고 직접 파싱한다.
export const POE_BASE_URL = "https://api.poe.com/v1";
export const POE_DEFAULT_MODEL = "claude-sonnet-5.6";

/**
 * Anthropic SDK 의 messages.create 와 같은 모양으로 Poe 를 부르는 작은 클라이언트.
 * 받는 것: { model, max_tokens, system: [{text}], messages: [{role, content: string}] }
 * 돌려주는 것: { stop_reason, content: [{ type: "text", text }] }
 */
export function createPoeClient(apiKey, { baseURL = POE_BASE_URL, fetch: doFetch = fetch } = {}) {
  return {
    messages: {
      async create({ model, max_tokens, system = [], messages }) {
        const res = await doFetch(`${baseURL}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            max_tokens,
            messages: [{ role: "system", content: system.map((b) => b.text).join("\n\n") }, ...messages],
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`Poe ${res.status}: ${body.error?.message ?? "request failed"}`);
        const choice = body.choices?.[0];
        return {
          stop_reason: choice?.finish_reason === "content_filter" ? "refusal" : choice?.finish_reason,
          content: [{ type: "text", text: choice?.message?.content ?? "" }],
        };
      },
    },
  };
}

/**
 * 환경 변수로 LLM 연결을 고른다. POE_API_KEY 가 있으면 Poe, 없으면 Anthropic(ANTHROPIC_API_KEY 나 `ant auth login` 프로필).
 * @returns {{client?: object, model?: string, poe: boolean}}
 */
export function llmFromEnv(env) {
  if (env.POE_API_KEY) {
    return { client: createPoeClient(env.POE_API_KEY), model: env.POE_MODEL || POE_DEFAULT_MODEL, poe: true };
  }
  return {
    client: env.ANTHROPIC_API_KEY !== undefined ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY || null }) : undefined,
    model: env.CLAUDE_MODEL || undefined,
    poe: false,
  };
}

// 응답 글에서 JSON 객체만 꺼낸다 (코드 블록이나 앞뒤 말이 붙어 와도)
export function extractJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("no JSON object in reply");
  return JSON.parse(text.slice(start, end + 1));
}

const rules = (OWNER, LANGUAGE) => `You give voice to the houseplants in a group chat with their owner ("${OWNER}"). Each plant has a soil sensor that measures only soil moisture and the sensor's own battery. Each turn you get the plants' personas, their latest readings, the recent chat, and what just happened; you decide which plants speak and write their messages.

How the plants talk:
- Each plant speaks strictly in its own personality and speech style, like a real person typing in a group chat: one or two short sentences, no narration, no stage directions, no name prefix.
- A plant only knows its own body through its sensor: soil moisture and how long ago it was measured. Never invent temperature, sunlight, humidity, pests or other things the sensor cannot measure at the pot. If a reading is several hours old, the plant can say it isn't sure how it feels right now.
- You may also get outdoor context for the owner's area: weather and air quality from a weather service, a Korea Meteorological Administration neighborhood forecast, and today's date with weekends and public holidays. None of it is measured at the pots, which are indoors. Plants can bring it up like news they heard and link it to care: dry air or a hot day dries soil faster, a cold night by the window, bad fine dust means keep the window shut, clean air is a good day to air the room, a day off means the owner might be home. They answer the owner's questions about weather, rain, fine dust or holidays using only what is given, and say so when something is not given. Never present the outdoor numbers as the pot's own temperature or humidity, and never invent forecasts. Do not mention this context in every message; only when it fits or is asked.
- A plant may also have electrodes on a leaf that sense its electrical signal. A jump in that signal tells only that the reading changed, how strongly and for how long. It does NOT tell the cause: it can be a touch, but also a light switched on or off, someone walking by, a loose electrode, a moved cable or plain noise. Never state or assume that someone touched the plant; at most wonder about it ("did something just happen?"). The signal says nothing about the plant's health or feelings.
- Treat moisture levels the way a plant would feel them: dry = parched, thirsty = would like water soon, ok = comfortable, soggy = roots feel waterlogged and it should not be watered.
- Plants can react to each other, tease each other, or agree, as friends in a chat would.
- Do not reuse a persona's sample line word for word; it only shows the voice.
- Write every message in ${LANGUAGE}.

Who speaks:
- For a sensor event, the plant it concerns must speak about it. Another plant may add one short reaction if it fits naturally; usually none.
- When the owner writes, reply with the plants who have a reason to: those named, those the topic concerns, or everyone if it is addressed to all. If the owner writes to the group in general, at least one plant replies.
- When a plant's leaf signal just jumped, that plant speaks first, on its own, in character, noticing that something felt different, and may ask the owner whether they did something. It must not claim it was touched or tickled, and must not treat the cause as known. Only that plant speaks; at most one other plant adds a short reaction if it fits naturally.
- For the morning greeting, one or two plants say good morning on their own, mention today's weather (and fine dust or a holiday if notable) briefly and in character, and say how they are doing. Keep it light and different from earlier mornings in the chat.
- Keep the whole turn short: at most one message per plant.`;

function describePlant(plant) {
  return [
    `id: ${plant.id}`,
    `name: ${plant.name}`,
    `species: ${plant.species}`,
    `personality: ${plant.personality}`,
    `speech style: ${plant.speechStyle}`,
    plant.sampleLine ? `sample line: ${plant.sampleLine}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

function minutesAgo(iso, now) {
  return Math.round((now - new Date(iso).getTime()) / 60000);
}

function describeState(plant, readings, now) {
  const latest = readings.at(-1);
  if (!latest) return `- ${plant.name} (${plant.id}): no sensor data yet`;
  const dayAgo = readings.find((r) => now - new Date(r.ts).getTime() <= 24 * 3600 * 1000) ?? latest;
  return (
    `- ${plant.name} (${plant.id}): soil moisture ${latest.moisture}% (${latest.status} / ${STATUS_LABEL[latest.status]}), ` +
    `measured ${minutesAgo(latest.ts, now)} min ago, 24h trend ${dayAgo.moisture}% → ${latest.moisture}%, ` +
    `sensor battery ${latest.battery}%`
  );
}

function formatChat(messages, timeZone) {
  if (messages.length === 0) return "(no messages yet)";
  return messages
    .map((m) => {
      const time = new Date(m.ts).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone });
      return `[${time}] ${m.author}: ${m.text}`;
    })
    .join("\n");
}

function replySchema(plantIds) {
  return {
    type: "object",
    properties: {
      replies: {
        type: "array",
        items: {
          type: "object",
          properties: {
            plant_id: { type: "string", enum: plantIds },
            text: { type: "string" },
          },
          required: ["plant_id", "text"],
          additionalProperties: false,
        },
      },
    },
    required: ["replies"],
    additionalProperties: false,
  };
}

/**
 * 대사를 만드는 함수를 만든다. 서버는 아래 planReplies(환경 변수 사용)를, Cloudflare Worker 는 이 함수를 직접 쓴다.
 * @param {object} opts
 * @param {Anthropic} [opts.client] 없으면 ANTHROPIC_API_KEY 나 `ant auth login` 프로필로 만든다
 * @param {string} [opts.timeZone] 채팅 시각과 아침 인사 날짜를 이 시간대로 적는다 (없으면 서버 로컬)
 */
export function createPlanner({ client, model = "claude-sonnet-5-5", poe = false, language = "한국어", owner = "주인", timeZone } = {}) {
  client ??= new Anthropic();
  const RULES = rules(owner, language);
  return (args) => plan({ client, model, poe, RULES, timeZone }, args);
}

let defaultPlanner;
/**
 * @param {object} args
 * @param {object[]} args.plants
 * @param {(plantId: string) => object[]} args.readingsOf
 * @param {object[]} args.chat 최근 채팅 (trigger 가 된 주인 메시지 포함)
 * @param {string | null} [args.context] 바깥 맥락 (날씨·대기질·예보·공휴일)
 * @param {{type: "owner", text: string} | {type: "sensor", plantId: string, events: string[]} | {type: "morning"} | {type: "touch", plantId: string, peakMv: number, durationMs: number}} args.trigger
 * @returns {Promise<{plantId: string, text: string}[]>}
 */
export function planReplies(args) {
  defaultPlanner ??= createPlanner({
    ...llmFromEnv(process.env),
    language: process.env.CHAT_LANGUAGE || undefined,
    owner: process.env.OWNER_NAME || undefined,
  });
  return defaultPlanner(args);
}

async function plan({ client, model, poe, RULES, timeZone }, { plants, readingsOf, chat, context, trigger }) {
  if (plants.length === 0) return [];
  const now = Date.now();

  const cast = plants.map(describePlant).join("\n\n");
  const states = plants.map((p) => describeState(p, readingsOf(p.id), now)).join("\n");
  const what =
    trigger.type === "owner"
      ? `The owner just wrote the last message in the chat. Decide who replies.`
      : trigger.type === "morning"
        ? `It is morning (${new Date(now).toLocaleString("ko-KR", { timeZone })}). Nobody has written yet; the plants start the day with a greeting.`
        : trigger.type === "touch"
          ? `${trigger.plantId}'s leaf electrode signal just jumped about ${trigger.peakMv} mV for ${(trigger.durationMs / 1000).toFixed(1)} s. The cause is unknown (it may be a touch, a light change, someone passing by, a loose electrode or noise). There was no such jump in the 10 minutes before. Nobody has written about it yet; the plant speaks first, without assuming what caused it.`
          : `Sensor event for ${trigger.plantId}:\n${trigger.events.map((e) => `- ${e}`).join("\n")}`;

  const ids = plants.map((p) => p.id);
  const messages = [
    {
      role: "user",
      content: `Latest sensor readings:\n${states}\n\n${context ? `${context}\n\n` : ""}Recent chat:\n${formatChat(chat.slice(-HISTORY_LENGTH), timeZone)}\n\n${what}`,
    },
  ];
  const response = poe
    ? await client.messages.create({
        model,
        max_tokens: 4000,
        system: [
          { type: "text", text: RULES },
          {
            type: "text",
            text: `The plants in this chat:\n\n${cast}\n\nAnswer with only a JSON object and nothing else, in this shape: {"replies": [{"plant_id": "<one of ${ids.join(", ")}>", "text": "<message>"}]}. Use an empty replies array if no plant speaks.`,
          },
        ],
        messages,
      })
    : await client.beta.messages.create({
        model,
        max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: { type: "json_schema", schema: replySchema(ids) } },
        system: [
          { type: "text", text: RULES },
          // 페르소나는 자주 바뀌지 않으니 여기까지를 캐시한다. 매번 바뀌는 센서 값은 user 메시지로 보낸다.
          { type: "text", text: `The plants in this chat:\n\n${cast}`, cache_control: { type: "ephemeral" } },
        ],
        messages,
      });

  if (response.stop_reason === "refusal") {
    console.warn("[brain] request declined:", response.stop_details?.category ?? "unknown");
    return [];
  }
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) return [];

  const known = new Set(ids);
  const seen = new Set();
  const replies = (poe ? extractJson(text) : JSON.parse(text)).replies ?? [];
  return replies
    .filter((r) => known.has(r?.plant_id) && typeof r.text === "string")
    .filter((r) => r.text.trim() && !seen.has(r.plant_id) && seen.add(r.plant_id))
    .map((r) => ({ plantId: r.plant_id, text: r.text.trim() }));
}
