// Worker 용 Discord 어댑터. Worker 는 Discord 게이트웨이에 상시 연결할 수 없어서
// 식물이 webhook 으로 말하는 것(보내기)만 한다. Discord 채널에서 쓴 글은 식물에게 전달되지 않는다.
export function createDiscordWebhook(url) {
  const send = async (body) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  };
  return {
    name: "discord",
    async start() {},
    sendAsPlant: (plant, text) => send({ content: text, username: plant.name, avatar_url: plant.avatarUrl || undefined }),
    relayOwner: (author, text) => send({ content: text, username: `${author} (웹)` }),
  };
}
