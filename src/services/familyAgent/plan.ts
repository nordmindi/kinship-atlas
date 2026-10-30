export type AgentGender = "male" | "female" | "other";
export type AgentRelationType = "parent" | "spouse" | "sibling";

export interface AgentPerson {
  id: string;
  firstName: string;
  lastName: string;
  gender: AgentGender;
  birthYear?: number;
  deathYear?: number;
  birthPlace?: string;
}

export interface AgentRelation {
  fromId: string;
  toId: string;
  type: AgentRelationType;
}

export interface AgentStory {
  title: string;
  content: string;
}

export interface FamilyNarrativePlan {
  summary: string;
  people: AgentPerson[];
  relations: AgentRelation[];
  story?: AgentStory;
}

const GENDERS: AgentGender[] = ["male", "female", "other"];
const RELATION_TYPES: AgentRelationType[] = ["parent", "spouse", "sibling"];

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function year(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number(text(value));
  if (!Number.isInteger(parsed)) return undefined;
  const current = new Date().getFullYear();
  if (parsed < 1000 || parsed > current) return undefined;
  return parsed;
}

/** Year-only dates are stored as 1 January so the existing date column can hold them. */
export function birthYearToDate(yearValue: number | undefined): string | undefined {
  if (!yearValue) return undefined;
  return `${yearValue}-01-01`;
}

export function preparePlan(raw: unknown): FamilyNarrativePlan {
  const root = asRecord(raw);
  if (!root) throw new Error("The model did not return a family plan.");

  const people: AgentPerson[] = [];
  const seen = new Set<string>();
  const rawPeople = Array.isArray(root.people) ? root.people : [];

  rawPeople.forEach((item, index) => {
    const person = asRecord(item);
    if (!person) return;
    const firstName = text(person.firstName);
    const lastName = text(person.lastName);
    if (!firstName || !lastName) return;
    const id = text(person.id) || `p${index + 1}`;
    if (seen.has(id)) return;
    seen.add(id);
    const gender = text(person.gender).toLowerCase();
    people.push({
      id,
      firstName,
      lastName,
      gender: GENDERS.includes(gender as AgentGender) ? (gender as AgentGender) : "other",
      birthYear: year(person.birthYear),
      deathYear: year(person.deathYear),
      birthPlace: text(person.birthPlace) || undefined,
    });
  });

  if (people.length === 0) {
    throw new Error("No people could be read from that note. Include names, and a birth year or place if you know them.");
  }

  const relations: AgentRelation[] = [];
  const rawRelations = Array.isArray(root.relations) ? root.relations : [];
  rawRelations.forEach((item) => {
    const relation = asRecord(item);
    if (!relation) return;
    const fromId = text(relation.fromId);
    const toId = text(relation.toId);
    const type = text(relation.type).toLowerCase();
    if (!seen.has(fromId) || !seen.has(toId) || fromId === toId) return;
    if (!RELATION_TYPES.includes(type as AgentRelationType)) return;
    const duplicate = relations.some(
      (existing) =>
        existing.type === type &&
        ((existing.fromId === fromId && existing.toId === toId) ||
          (existing.type !== "parent" && existing.fromId === toId && existing.toId === fromId))
    );
    if (!duplicate) relations.push({ fromId, toId, type: type as AgentRelationType });
  });

  const storyRecord = asRecord(root.story);
  const storyContent = text(storyRecord?.content);
  const story = storyContent
    ? { title: text(storyRecord?.title) || "Family note", content: storyContent }
    : undefined;

  return {
    summary: text(root.summary) || `Found ${people.length} people.`,
    people,
    relations,
    story,
  };
}

export interface AgentLookup {
  kind: "members" | "stories";
  name?: string;
}

export interface AgentReply {
  reply: string;
  plan?: FamilyNarrativePlan;
  lookup?: AgentLookup;
  actions?: { label: string; to: string; memberId?: string }[];
  anchor?: { id: string; name: string; gender: "male" | "female" | "other" };
  focus?: { id: string; name: string; gender: "male" | "female" | "other" };
}

function jsonObject(content: string): Record<string, unknown> | null {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced?.[1] ?? content).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return asRecord(JSON.parse(body.slice(start, end + 1)) as unknown);
  } catch {
    return null;
  }
}

export function parseModelJson(content: string): FamilyNarrativePlan {
  const root = jsonObject(content);
  if (!root) throw new Error("The model did not return JSON.");
  return preparePlan(root);
}

/** Reads a chat reply. A missing or invalid plan is ignored so a normal answer still shows. */
export function parseAgentReply(content: string): AgentReply {
  const root = jsonObject(content);
  if (!root) {
    const reply = content.trim();
    return { reply: reply || "I could not read that." };
  }

  let plan: FamilyNarrativePlan | undefined;
  const planSource = asRecord(root.plan) ?? (Array.isArray(root.people) ? root : null);
  if (planSource) {
    try {
      const prepared = preparePlan(planSource);
      if (prepared.people.length > 0) plan = prepared;
    } catch {
      plan = undefined;
    }
  }

  const lookupKind = text(root.lookup).toLowerCase();
  const lookup = lookupKind === "members" || lookupKind === "stories"
    ? { kind: lookupKind, name: text(root.name) || undefined }
    : undefined;

  const reply = text(root.reply) || plan?.summary || "I could not read that.";
  return { reply, plan, lookup };
}
