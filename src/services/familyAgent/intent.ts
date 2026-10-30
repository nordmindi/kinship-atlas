export type UserIntent =
  | { mode: "lookup"; kind: "members" | "stories"; name?: string }
  | { mode: "add" }
  | { mode: "guide" };

const HOW_TO = /\b(how (do|can|to)|where (do|can) i|help me|explain|what does|what is a)\b/i;
const ASKING = /^(who|what|where|when|why|how|tell|show|find|is|are|do|does|did|can|could|which|whose|list)\b/i;
const FACTS = /\b(born|birth|married|marriage|spouse|husband|wife|child|children|son|daughter|died|death|sibling|brother|sister)\b|\b(?:1[0-9]{3}|20[0-2][0-9])\b/i;
const CREATE = /\b(add|create|save|record)\b/i;
const STORY = /\b(stor(?:y|ies)|memor(?:y|ies))\b/i;

const NAME_STOP = new Set([
  "a", "an", "about", "add", "all", "and", "any", "are", "born", "brother", "can", "child", "children",
  "connection", "connections", "create", "daughter", "did", "do", "does", "family", "father", "find",
  "for", "from", "have", "he", "her", "hers", "him", "his", "how", "husband", "i", "in", "info",
  "information", "is", "know", "list", "many", "married", "me", "member", "members", "memor",
  "memories", "memory", "mother", "my", "of", "on", "our", "parent", "parents", "people", "person",
  "please", "record", "relationship", "relationships", "save", "saved", "she", "show", "sibling",
  "sister", "someone", "son", "spouse", "stor", "stories", "story", "tell", "the", "their", "them",
  "there", "they", "this", "that", "to", "tree", "was", "were", "what", "when", "where", "which",
  "who", "whom", "whose", "wife", "with", "you",
]);

/** Pull a person or story name out of a question. Generic questions keep no name so the full list is used. */
export function extractSearchName(text: string): string | undefined {
  const words = text
    .replace(/[?.,!]/g, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word && !NAME_STOP.has(word.toLowerCase()));
  if (words.length === 0 || words.length > 4) return undefined;
  return words.join(" ");
}

export function classifyUserIntent(text: string): UserIntent {
  const trimmed = text.trim();
  if (HOW_TO.test(trimmed)) return { mode: "guide" };

  const asking = trimmed.endsWith("?") || ASKING.test(trimmed) || /\b(about|who is|who's|tell me)\b/i.test(trimmed);
  const creating = CREATE.test(trimmed) && !asking;
  const facts = FACTS.test(trimmed);

  if ((facts || creating) && !asking) return { mode: "add" };
  if (asking || trimmed.split(/\s+/).length <= 5) {
    return {
      mode: "lookup",
      kind: STORY.test(trimmed) ? "stories" : "members",
      name: extractSearchName(trimmed),
    };
  }
  return { mode: "guide" };
}

export type AnswerFocus = "spouse" | "parent" | "child" | "sibling" | "birth" | "death" | "general";

export function answerFocus(text: string): AnswerFocus {
  if (/\b(wife|husband|spouse|married)\b/i.test(text)) return "spouse";
  if (/\b(mother|father|parent|parents)\b/i.test(text)) return "parent";
  if (/\b(child|children|son|daughter|kids)\b/i.test(text)) return "child";
  if (/\b(brother|sister|sibling)\b/i.test(text)) return "sibling";
  if (/\b(died|death)\b/i.test(text)) return "death";
  if (/\b(born|birth|where|place|from)\b/i.test(text)) return "birth";
  return "general";
}

export function isFollowUp(text: string): boolean {
  return /\b(he|she|they|him|her|his|hers|their|them)\b/i.test(text);
}

export interface RememberedPerson {
  id: string;
  name: string;
  gender: "male" | "female" | "other";
}

/** A later "she" or "he" stays on the matching person from the last answer. */
export function pickRememberedPerson(
  text: string,
  focus?: RememberedPerson,
  anchor?: RememberedPerson
): RememberedPerson | undefined {
  const people = [focus, anchor].filter((person): person is RememberedPerson => Boolean(person));
  const unique = people.filter((person, index) => people.findIndex((item) => item.id === person.id) === index);
  if (/\b(she|her|hers)\b/i.test(text)) return unique.find((person) => person.gender === "female") ?? focus ?? anchor;
  if (/\b(he|him|his)\b/i.test(text)) return unique.find((person) => person.gender === "male") ?? anchor ?? focus;
  return focus ?? anchor;
}
