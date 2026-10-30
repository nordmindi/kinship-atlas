import { APP_GUIDE } from "./guide";
import { answerFromRecords } from "./familyData";
import { answerFocus, classifyUserIntent, isFollowUp, pickRememberedPerson, RememberedPerson } from "./intent";
import { AgentReply, parseAgentReply } from "./plan";

const OLLAMA_BASE = "/agent/ollama";

export interface AgentChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface OllamaMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface OllamaTag {
  name?: string;
}

interface ChatOptions {
  canWrite: boolean;
  page: string;
  anchor?: RememberedPerson;
  focus?: RememberedPerson;
}

async function resolveModel(): Promise<string> {
  const preferred = (import.meta.env.VITE_LOCAL_MODEL_NAME as string | undefined)?.trim();
  const response = await fetch(`${OLLAMA_BASE}/api/tags`);
  if (!response.ok) {
    throw new Error("The local model is not running. Start Ollama, then pull a model such as llama3.2.");
  }
  const body = (await response.json()) as { models?: OllamaTag[] };
  const names = (body.models ?? []).map((model) => model.name).filter((name): name is string => Boolean(name));
  if (names.length === 0) {
    throw new Error("Ollama is running but has no model. Run: ollama pull llama3.2");
  }
  if (!preferred) return names[0];
  return names.find((name) => name === preferred || name.startsWith(`${preferred}:`)) ?? names[0];
}

function systemPrompt(options: ChatOptions): string {
  return `You are the Kinship Atlas family agent. Chat with the signed-in user about the app and their family.
The user is on ${options.page}. They ${options.canWrite ? "can add records" : "can only view records"}.

Return only JSON:
{"reply":"","lookup":null,"name":"","plan":null}

reply is the message the user reads.
lookup is "members" or "stories" when the question needs people, relationships, dates, places, counts, or stories already saved. Otherwise null. name is an optional search word.
When lookup is set, keep reply to one short sentence. You will receive the records and then answer.
plan must stay null for questions, lookups, and how-to answers. Set plan only when the user is giving facts to add someone. When they are, plan is:
{"summary":"","people":[{"id":"p1","firstName":"","lastName":"","gender":"male","birthYear":1969,"deathYear":null,"birthPlace":""}],"relations":[{"fromId":"p1","toId":"p2","type":"spouse"}],"story":{"title":"","content":""}}
For a parent relation, fromId is the parent and toId is the child. Use one spouse relation. Use gender other when the note does not make it clear. Do not invent a day. ${options.canWrite ? "Ask them to confirm with the button; do not claim the records are already saved." : "Do not set plan. Explain that a viewer cannot add records."}

Never invent family facts. If a person is not in the supplied records, say they are not in the tree.
For how the app works, use this guide and do not invent screens:
${APP_GUIDE}`;
}

async function complete(model: string, messages: OllamaMessage[]): Promise<string> {
  const response = await fetch(`${OLLAMA_BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: false, format: "json", messages }),
  });
  if (!response.ok) {
    throw new Error(`The local model returned ${response.status}. Check that Ollama is running.`);
  }
  const body = (await response.json()) as { message?: { content?: string } };
  if (!body.message?.content) throw new Error("The local model returned an empty answer.");
  return body.message.content;
}

export async function chatWithAgent(history: AgentChatMessage[], options: ChatOptions): Promise<AgentReply> {
  const recent = history.slice(-12);
  if (!recent.some((message) => message.role === "user" && message.content.trim())) {
    throw new Error("Write a question or a family note first.");
  }

  const latest = [...recent].reverse().find((message) => message.role === "user");
  const intent = classifyUserIntent(latest?.content ?? "");

  if (intent.mode === "lookup") {
    const asked = latest?.content ?? "";
    const remembered = isFollowUp(asked) ? pickRememberedPerson(asked, options.focus, options.anchor) : undefined;
    if (isFollowUp(asked) && !intent.name && !remembered) {
      return { reply: "Tell me the person's name first, for example Adam Ahmed." };
    }
    const answer = await answerFromRecords(intent.kind, intent.name ?? remembered?.name, answerFocus(asked));
    const anchor = options.anchor && answer.anchor && answer.anchor.id !== options.anchor.id ? options.anchor : answer.anchor ?? options.anchor;
    return { reply: answer.reply, actions: answer.actions, anchor, focus: answer.focus ?? answer.anchor ?? options.focus };
  }

  let model: string;
  try {
    model = await resolveModel();
  } catch (error) {
    if (error instanceof Error && (error.message.startsWith("Ollama") || error.message.startsWith("The local model"))) {
      throw error;
    }
    throw new Error("Could not reach the local model at Ollama (http://127.0.0.1:11434). Start it with: ollama serve");
  }

  const messages: OllamaMessage[] = [
    { role: "system", content: systemPrompt(options) },
    ...recent,
  ];
  const answer = parseAgentReply(await complete(model, messages));
  if (intent.mode !== "add" || !options.canWrite) {
    return { reply: answer.reply };
  }
  return { reply: answer.plan?.summary || answer.reply, plan: answer.plan };
}
