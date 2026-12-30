import test from "node:test";
import assert from "node:assert/strict";
import { changeQueued, queueIds } from "../../resources/bridge/queue.mjs";
function fixture() {
  const texts = ["repeat", "repeat"];
  const messages = texts.map((text, id) => ({
    role: "user",
    content: [
      { type: "text", text },
      { type: "image", id },
    ],
  }));
  const session = { getSteeringMessages: () => texts, agent: { steeringQueue: { messages } }, _emitQueueUpdate: () => {} };
  return { texts, messages, session, ids: queueIds(session).steering };
}
test("a specific duplicate keeps its attachments on edit and can be removed by ID", () => {
  const { messages, session, ids, texts } = fixture();
  assert.notEqual(ids[0], ids[1]);
  changeQueued(session, ids[1], "repeat", "new");
  assert.deepEqual(texts, ["repeat", "new"]);
  assert.equal(messages[1].content[1].id, 1);
  assert.deepEqual(queueIds(session).steering, ids);
  changeQueued(session, ids[0], "repeat", null);
  assert.deepEqual(texts, ["new"]);
  assert.equal(messages[0].content[1].id, 1);
});
test("drain and turn completion during editing cannot target another message", () => {
  const { messages, session, ids, texts } = fixture();
  messages.shift();
  assert.throws(() => changeQueued(session, ids[0], "repeat", "new"), /delivered/);
  texts.shift();
  assert.throws(() => changeQueued(session, ids[0], "repeat", null), /delivered/);
  assert.equal(messages[0].content[0].text, "repeat");
  messages.length = texts.length = 0;
  assert.throws(() => changeQueued(session, ids[1], "repeat", "new"), /delivered/);
  assert.equal(messages.length, 0);
});
