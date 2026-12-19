// 센서 이벤트와 주인 메시지를 받아 식물들의 답장을 만들고, 연결된 모든 메신저로 내보낸다.
// (인포그래픽의 Step 6: Messenger Conversation)

/**
 * 메신저 어댑터 인터페이스
 *   name: string
 *   start(onOwnerMessage: ({author, text}) => void): Promise<void>
 *   sendAsPlant(plant, text): Promise<void>
 *   relayOwner?(author, text): Promise<void>   다른 채널에서 온 주인 메시지를 이 채널에도 보여줄 때
 */
// context: Claude 에 함께 넘길 바깥 맥락(날씨, 대기질, 예보, 공휴일)을 문자열로 돌려주는 함수
export function createHub({ store, planReplies, messengers, context = () => null }) {
  // Claude 호출이 겹치면 식물들이 서로의 답을 못 보고 말하게 되므로 한 번에 하나씩 처리한다.
  let queue = Promise.resolve();
  let pending = 0; // 답장을 만드는 중인 작업 수. 채팅방의 "입력 중" 표시에 쓴다
  const enqueue = (job) => {
    pending++;
    queue = queue
      .then(job)
      .catch((err) => console.error("[hub] reply failed:", err.message))
      .finally(() => pending--);
    return queue;
  };

  async function speak(trigger) {
    const plants = store.plants();
    const replies = await planReplies({
      plants,
      readingsOf: (id) => store.readings(id),
      chat: store.recentChat(30),
      context: context(),
      trigger,
    });
    for (const { plantId, text } of replies) {
      const plant = store.plant(plantId);
      store.addChat({ role: "plant", plantId, author: plant.name, text });
      await Promise.allSettled(
        messengers.map((m) =>
          m.sendAsPlant(plant, text).catch((err) => console.error(`[${m.name}] send failed:`, err.message)),
        ),
      );
    }
  }

  const hub = {
    busy: () => pending > 0,

    async start() {
      for (const m of messengers) {
        await m.start(({ author, text }) => hub.ownerMessage({ author, text, source: m.name }));
        console.log(`[hub] messenger started: ${m.name}`);
      }
    },

    ownerMessage({ author, text, source }) {
      store.addChat({ role: "owner", author, text, source });
      for (const m of messengers) {
        if (m.name !== source && m.relayOwner) {
          m.relayOwner(author, text).catch((err) => console.error(`[${m.name}] relay failed:`, err.message));
        }
      }
      return enqueue(() => speak({ type: "owner", text }));
    },

    // 아침 인사 (morning.js 가 하루 한 번 부른다)
    morning() {
      return enqueue(() => speak({ type: "morning" }));
    },

    // 잎 전극이 분명한 터치를 감지했을 때 (worker/home.js 가 10분에 한 번까지만 부른다)
    touched(plant, { peakMv, durationMs }) {
      return enqueue(() => speak({ type: "touch", plantId: plant.id, peakMv, durationMs }));
    },

    sensorEvents(plant, events) {
      return enqueue(() => speak({ type: "sensor", plantId: plant.id, events }));
    },
  };
  return hub;
}
