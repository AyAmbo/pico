import { randomUUID } from "node:crypto";

// Pi 1.11 emits queue_update before it pushes the actual message. Identify
// each object after that synchronous operation. Never rebuild a queue from
// strings: identical prompts can have different attachments.
const keys = new WeakMap();
function identity(message) {
  if (!keys.has(message)) keys.set(message, randomUUID());
  return keys.get(message);
}
function lane(session, name) {
  const messages = session.agent?.[name + "Queue"]?.messages;
  const texts = name === "steering" ? session.getSteeringMessages?.() : session.getFollowUpMessages?.();
  if (typeof session._emitQueueUpdate !== "function" || !Array.isArray(messages) || !Array.isArray(texts) || messages.length !== texts.length) return;
  if (!messages.every((m, i) => m?.role === "user" && m.content?.[0]?.type === "text" && m.content[0].text === texts[i])) return;
  return { messages, texts };
}
export function queueIds(session) {
  return { steering: lane(session, "steering")?.messages.map(identity) ?? [], followUp: lane(session, "followUp")?.messages.map(identity) ?? [] };
}
export function changeQueued(session, key, previous, text) {
  for (const name of ["steering", "followUp"]) {
    const current = lane(session, name);
    if (!current) continue;
    const { messages, texts } = current;
    const i = messages.findIndex((m) => identity(m) === key);
    if (i < 0 || texts[i] !== previous) continue;
    if (text === null) {
      session._queuedMessagesWithImages?.delete(messages[i]);
      messages.splice(i, 1);
      texts.splice(i, 1);
    } else {
      if (!text.trim()) throw Error("Enter a message.");
      messages[i].content[0].text = text;
      texts[i] = text;
    }
    session._emitQueueUpdate();
    return;
  }
  throw Error("That message was delivered or the queue changed. No other message was changed.");
}

// A notification only arms the next turn boundary. Keep agent text on the
// host until then so Stop, cancellation and permission changes still apply.
export function agentSteering(send) {
  const armed = new WeakSet();
  const waiting = new Map();
  return {
    arm(session) {
      armed.add(session);
    },
    reply({ id, value }) {
      waiting.get(id)?.(value);
    },
    async boundary(session, event, signal) {
      if (!armed.has(session) || !session.isStreaming || signal?.aborted || event.outcome !== "completed") return;
      // Give the user's own steering priority.
      if (session.getSteeringMessages().length) return;
      armed.delete(session);
      const id = randomUUID();
      const message = await new Promise((resolve) => {
        const finish = (value) => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(value);
        };
        const timer = setTimeout(() => finish(null), 3000);
        waiting.set(id, finish);
        send({ type: "pico_steer_ready", id });
      });
      if (!message || signal?.aborted || !session.isStreaming) return;
      // Check for more at the next boundary. Never pull a whole backlog at once.
      armed.add(session);
      await session.sendCustomMessage(
        { customType: "pico · " + message.sender, content: message.text, display: true, details: { picoSteer: message.deliveryId } },
        { triggerTurn: true, deliverAs: "steer" },
      );
    },
  };
}
