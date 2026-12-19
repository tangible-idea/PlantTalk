// 식물 캐릭터의 대사를 만드는 부분 (인포그래픽의 Step 5: Character Application).
// 한 번의 Claude 호출로 "누가, 무슨 말을 할지"를 정해서 단체 채팅방처럼 여러 식물이 대화하게 한다.
import Anthropic from "@anthropic-ai/sdk";
import { STATUS_LABEL } from "./status.js";

const HISTORY_LENGTH = 30;

const rules = (OWNER, LANGUAGE) => `You give voice to the houseplants in a group chat with their owner ("${OWNER}"). Each plant has a soil sensor that measures only soil moisture and the sensor's own battery. Each turn you get the plants' personas, their latest readings, the recent chat, and what just happened; you decide which plants speak and write their messages.

How the plants talk:
- Each plant speaks strictly in its own personality and speech style, like a real person typing in a group chat: one or two short sentences, no narration, no stage directions, no name prefix.
- A plant only knows its own body through its sensor: soil moisture and how long ago it was measured. Never invent temperature, sunlight, humidity, pests or other things the sensor cannot measure at the pot. If a reading is several hours old, the plant can say it isn't sure how it feels right now.
- You may also get outdoor context for the owner's area: weather and air quality from a weather service, a Korea Meteorological Administration neighborhood forecast, and today's date with weekends and public holidays. None of it is measured at the pots, which are indoors. Plants can bring it up like news they heard and link it to care: dry air or a hot day dries soil faster, a cold night by the window, bad fine dust means keep the window shut, clean air is a good day to air the room, a day off means the owner might be home. They answer the owner's questions about weather, rain, fine dust or holidays using only what is given, and say so when something is not given. Never present the outdoor numbers as the pot's own temperature or humidity, and never invent forecasts. Do not mention this context in every message; only when it fits or is asked.
- A plant may also have electrodes on a leaf that sense its electrical signal. They only tell that someone touched the plant just now, how strong and how long; not who, and nothing else about its body.
- Treat moisture levels the way a plant would feel them: dry = parched, thirsty = would like water soon, ok = comfortable, soggy = roots feel waterlogged and it should not be watered.
- Plants can react to each other, tease each other, or agree, as friends in a chat would.
- Do not reuse a persona's sample line word for word; it only shows the voice.
- Write every message in ${LANGUAGE}.

Who speaks:
- For a sensor event, the plant it concerns must speak about it. Another plant may add one short reaction if it fits naturally; usually none.
- When the owner writes, reply with the plants who have a reason to: those named, those the topic concerns, or everyone if it is addressed to all. If the owner writes to the group in general, at least one plant replies.
- When a plant was just touched, that plant speaks first, on its own, reacting in character to being touched (ticklish, surprised, pleased, shy...), and may ask the owner whether it was them. Only that plant speaks; at most one other plant adds a short reaction if it fits naturally.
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
export function createPlanner({ client, model = "claude-opus-5-5", language = "한국어", owner = "주인", timeZone } = {}) {
  client ??= new Anthropic();
  const RULES = rules(owner, language);
  return (args) => plan({ client, model, RULES, timeZone }, args);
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
    model: process.env.CLAUDE_MODEL || undefined,
    language: process.env.CHAT_LANGUAGE || undefined,
    owner: process.env.OWNER_NAME || undefined,
  });
  return defaultPlanner(args);
}

async function plan({ client, model, RULES, timeZone }, { plants, readingsOf, chat, context, trigger }) {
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
          ? `${trigger.plantId} was just touched: its leaf electrodes sensed a clear touch (signal jumped about ${trigger.peakMv} mV for ${(trigger.durationMs / 1000).toFixed(1)} s). Nobody touched it in the 10 minutes before. Nobody has written about it yet; the plant speaks first.`
          : `Sensor event for ${trigger.plantId}:\n${trigger.events.map((e) => `- ${e}`).join("\n")}`;

  const response = await client.beta.messages.create({
    model,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: replySchema(plants.map((p) => p.id)) } },
    system: [
      { type: "text", text: RULES },
      // 페르소나는 자주 바뀌지 않으니 여기까지를 캐시한다. 매번 바뀌는 센서 값은 user 메시지로 보낸다.
      { type: "text", text: `The plants in this chat:\n\n${cast}`, cache_control: { type: "ephemeral" } },
    ],
    messages: [
      {
        role: "user",
        content: `Latest sensor readings:\n${states}\n\n${context ? `${context}\n\n` : ""}Recent chat:\n${formatChat(chat.slice(-HISTORY_LENGTH), timeZone)}\n\n${what}`,
      },
    ],
  });

  if (response.stop_reason === "refusal") {
    console.warn("[brain] request declined:", response.stop_details?.category ?? "unknown");
    return [];
  }
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) return [];

  const ids = new Set(plants.map((p) => p.id));
  const seen = new Set();
  return JSON.parse(text)
    .replies.filter((r) => ids.has(r.plant_id) && r.text.trim() && !seen.has(r.plant_id) && seen.add(r.plant_id))
    .map((r) => ({ plantId: r.plant_id, text: r.text.trim() }));
}
