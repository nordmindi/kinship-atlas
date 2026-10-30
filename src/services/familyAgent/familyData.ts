import { supabase } from "@/integrations/supabase/client";
import { familyMemberService } from "@/services/familyMemberService";
import { FamilyMember } from "@/types";
import { lookupPeople, RecordAnswer } from "./answers";
import { AnswerFocus } from "./intent";
import { AgentLookup } from "./plan";

interface StoryRow {
  id: string;
  title: string;
  content: string;
  date: string | null;
  location: string | null;
}

interface StoryMemberName {
  story_id: string | null;
  family_members: { first_name: string | null; last_name: string | null } | { first_name: string | null; last_name: string | null }[] | null;
}

function yearOf(value?: string): string {
  return value ? value.slice(0, 4) : "unknown";
}

function includesName(haystack: string, name?: string): boolean {
  if (!name) return true;
  return haystack.toLowerCase().includes(name.trim().toLowerCase());
}

function plainText(value: string): string {
  return value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function relationPhrase(member: FamilyMember, names: Map<string, string>): string {
  if (member.relations.length === 0) return "No connections are saved.";
  const phrases = member.relations.map((relation) => {
    const other = names.get(relation.personId) ?? "someone";
    if (relation.type === "parent") return `parent of ${other}`;
    if (relation.type === "child") return `child of ${other}`;
    if (relation.type === "spouse") return `spouse of ${other}`;
    return `sibling of ${other}`;
  });
  return phrases.join(", ") + ".";
}

function describeOne(member: FamilyMember, names: Map<string, string>): string {
  const sentences = [`${member.firstName} ${member.lastName} is in the tree.`];
  if (member.birthDate || member.birthPlace) {
    const year = member.birthDate ? yearOf(member.birthDate) : "";
    const place = member.birthPlace ? ` in ${member.birthPlace}` : "";
    sentences.push(year ? `Born ${year}${place}.` : `Birth place: ${member.birthPlace}.`);
  } else {
    sentences.push("No birth date or birth place is saved.");
  }
  if (member.deathDate) sentences.push(`Died ${yearOf(member.deathDate)}.`);
  sentences.push(relationPhrase(member, names));
  const bio = member.bio ? plainText(member.bio) : "";
  if (bio) sentences.push(bio);
  return sentences.join(" ");
}

export function describeMembers(members: FamilyMember[], name?: string): string {
  const names = new Map(members.map((member) => [member.id, `${member.firstName} ${member.lastName}`]));
  if (!name) {
    if (members.length === 0) return "The tree has no people yet.";
    const listed = members.slice(0, 30).map((member) => `${member.firstName} ${member.lastName}`).join(", ");
    const more = members.length > 30 ? ` And ${members.length - 30} more.` : "";
    return `There are ${members.length} people in the tree: ${listed}.${more}`;
  }
  const matched = members.filter((member) => includesName(`${member.firstName} ${member.lastName}`, name));
  if (matched.length === 0) return `No one named ${name} is in the tree.`;
  return matched.map((member) => describeOne(member, names)).join("\n\n");
}

function memberLine(member: FamilyMember, names: Map<string, string>): string {
  const relations = member.relations
    .map((relation) => `${relation.type} of ${names.get(relation.personId) ?? "someone"}`)
    .join(", ");
  const place = member.birthPlace ? ` in ${member.birthPlace}` : "";
  const died = member.deathDate ? `, died ${yearOf(member.deathDate)}` : "";
  return `${member.firstName} ${member.lastName}, born ${yearOf(member.birthDate)}${place}${died}${relations ? `; ${relations}` : ""}`;
}

function memberCatalog(members: FamilyMember[], name?: string): string {
  const names = new Map(members.map((member) => [member.id, `${member.firstName} ${member.lastName}`]));
  const matched = name
    ? members.filter((member) => includesName(`${member.firstName} ${member.lastName}`, name))
    : members;
  const relatedIds = new Set(matched.flatMap((member) => member.relations.map((relation) => relation.personId)));
  const shown = name
    ? members.filter((member) => matched.some((match) => match.id === member.id) || relatedIds.has(member.id))
    : members.slice(0, 60);
  const header = `People in the tree: ${members.length}. Showing ${shown.length}.`;
  if (shown.length === 0) return `${header}\nNo matching person.`;
  return [header, ...shown.map((member) => memberLine(member, names))].join("\n");
}

function memberNames(value: StoryMemberName["family_members"]): string {
  const row = Array.isArray(value) ? value[0] : value;
  return `${row?.first_name ?? ""} ${row?.last_name ?? ""}`.trim();
}

async function storyCatalog(name?: string): Promise<RecordAnswer> {
  const { data, error } = await supabase
    .from("family_stories")
    .select("id, title, content, date, location")
    .order("date", { ascending: false, nullsFirst: false })
    .limit(40);

  if (error) return { reply: `Stories could not be read: ${error.message}`, actions: [] };
  const rows = (data ?? []) as StoryRow[];
  const ids = rows.map((story) => story.id);
  const peopleByStory = new Map<string, string[]>();
  if (ids.length > 0) {
    const members = await supabase
      .from("story_members")
      .select("story_id, family_members(first_name, last_name)")
      .in("story_id", ids);
    if (!members.error) {
      for (const row of (members.data ?? []) as StoryMemberName[]) {
        if (!row.story_id) continue;
        const person = memberNames(row.family_members);
        if (!person) continue;
        peopleByStory.set(row.story_id, [...(peopleByStory.get(row.story_id) ?? []), person]);
      }
    }
  }

  const lines = rows
    .map((story) => {
      const people = (peopleByStory.get(story.id) ?? []).join(", ");
      const text = plainText(story.content).slice(0, 280);
      return {
        id: story.id,
        line: `${story.title}${story.date ? ` (${story.date.slice(0, 10)})` : ""}${story.location ? `, ${story.location}` : ""}${people ? `. People: ${people}` : ""}. ${text}`,
        people,
        title: story.title,
        text,
      };
    })
    .filter((story) => includesName(`${story.title} ${story.text} ${story.people}`, name))
    .slice(0, 12);

  if (lines.length === 0) return { reply: name ? `No stories mention ${name}.` : "No stories are saved.", actions: [] };
  return {
    reply: lines.map((story) => story.line).join("\n"),
    actions: lines.slice(0, 3).map((story) => ({ label: story.title, to: `/story/${story.id}` })),
  };
}

export async function loadFamilyContext(lookup: AgentLookup): Promise<string> {
  if (lookup.kind === "stories") return (await storyCatalog(lookup.name)).reply;
  const members = await familyMemberService.getAllFamilyMembers();
  return memberCatalog(members, lookup.name);
}

export async function answerFromRecords(
  kind: "members" | "stories",
  name: string | undefined,
  focus: AnswerFocus
): Promise<RecordAnswer> {
  if (kind === "stories") return storyCatalog(name);
  const members = await familyMemberService.getAllFamilyMembers();
  return lookupPeople(members, name, focus);
}
