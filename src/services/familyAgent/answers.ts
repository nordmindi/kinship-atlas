import { FamilyMember } from "@/types";
import { AnswerFocus, RememberedPerson } from "./intent";

export interface AgentAction {
  label: string;
  to: string;
  memberId?: string;
}

export interface RecordAnswer {
  reply: string;
  actions: AgentAction[];
  anchor?: RememberedPerson;
  focus?: RememberedPerson;
}

function yearOf(value?: string): string {
  return value ? value.slice(0, 4) : "";
}

function personOf(member: FamilyMember): RememberedPerson {
  return {
    id: member.id,
    name: `${member.firstName} ${member.lastName}`,
    gender: member.gender,
  };
}

function includesName(member: FamilyMember, name: string): boolean {
  return `${member.firstName} ${member.lastName}`.toLowerCase().includes(name.trim().toLowerCase());
}

function actionsFor(person: RememberedPerson): AgentAction[] {
  return [
    { label: "Open profile", to: `/family-member/${person.id}` },
    { label: "Show on tree", to: "/family-tree", memberId: person.id },
  ];
}

function related(member: FamilyMember, type: FamilyMember["relations"][number]["type"], names: Map<string, string>): RememberedPerson[] {
  return member.relations
    .filter((relation) => relation.type === type)
    .map((relation) => ({
      id: relation.personId,
      name: names.get(relation.personId) ?? "someone in the tree",
      gender: "other" as const,
    }));
}

function birthSentence(member: FamilyMember): string {
  const year = yearOf(member.birthDate);
  if (year && member.birthPlace) return `${personOf(member).name} was born in ${year} in ${member.birthPlace}.`;
  if (year) return `${personOf(member).name} was born in ${year}. No birth place is saved.`;
  if (member.birthPlace) return `${personOf(member).name}'s birth place is ${member.birthPlace}. No birth year is saved.`;
  return `No birth date or birth place is saved for ${personOf(member).name}.`;
}

function relationSentence(member: FamilyMember, names: Map<string, string>): string {
  const parts = [
    ...related(member, "spouse", names).map((person) => `spouse of ${person.name}`),
    ...related(member, "parent", names).map((person) => `parent of ${person.name}`),
    ...related(member, "child", names).map((person) => `child of ${person.name}`),
    ...related(member, "sibling", names).map((person) => `sibling of ${person.name}`),
  ];
  if (parts.length === 0) return "No connections are saved.";
  return `${parts.join(", ")}.`;
}

export function lookupPeople(members: FamilyMember[], name: string | undefined, focus: AnswerFocus): RecordAnswer {
  const names = new Map(members.map((member) => [member.id, `${member.firstName} ${member.lastName}`]));
  if (!name) {
    if (members.length === 0) return { reply: "The tree has no people yet.", actions: [] };
    const listed = members.slice(0, 20).map((member) => personOf(member).name).join(", ");
    const more = members.length > 20 ? ` And ${members.length - 20} more.` : "";
    return { reply: `There are ${members.length} people in the tree: ${listed}.${more}`, actions: [] };
  }

  const matched = members.filter((member) => includesName(member, name));
  if (matched.length === 0) return { reply: `No one named ${name} is in the tree.`, actions: [] };
  if (matched.length > 1) {
    return {
      reply: `Several people match ${name}: ${matched.map((member) => personOf(member).name).join(", ")}. Open one to continue.`,
      actions: matched.slice(0, 5).map((member) => ({
        label: personOf(member).name,
        to: `/family-member/${member.id}`,
      })),
    };
  }

  const member = matched[0];
  const subject = personOf(member);
  const genderById = new Map(members.map((item) => [item.id, item.gender]));
  const withGender = (people: RememberedPerson[]) =>
    people.map((person) => ({ ...person, gender: genderById.get(person.id) ?? person.gender }));

  if (focus === "spouse") {
    const spouses = withGender(related(member, "spouse", names));
    const reply = spouses.length
      ? `${subject.name} is the spouse of ${spouses.map((person) => person.name).join(", ")}.`
      : `${subject.name} has no spouse saved.`;
    const highlighted = spouses.length === 1 ? spouses[0] : subject;
    return { reply, actions: actionsFor(highlighted), anchor: subject, focus: highlighted };
  }

  if (focus === "child") {
    const children = withGender(related(member, "parent", names));
    const reply = children.length
      ? `${subject.name} is the parent of ${children.map((person) => person.name).join(", ")}.`
      : `${subject.name} has no children saved.`;
    return { reply, actions: actionsFor(children[0] ?? subject), anchor: subject, focus: children.length === 1 ? children[0] : subject };
  }

  if (focus === "parent") {
    const parents = withGender(related(member, "child", names));
    const reply = parents.length
      ? `${subject.name} is the child of ${parents.map((person) => person.name).join(", ")}.`
      : `${subject.name} has no parents saved.`;
    return { reply, actions: actionsFor(parents[0] ?? subject), anchor: subject, focus: parents.length === 1 ? parents[0] : subject };
  }

  if (focus === "sibling") {
    const siblings = withGender(related(member, "sibling", names));
    const reply = siblings.length
      ? `${subject.name} is the sibling of ${siblings.map((person) => person.name).join(", ")}.`
      : `${subject.name} has no siblings saved.`;
    return { reply, actions: actionsFor(siblings[0] ?? subject), anchor: subject, focus: siblings.length === 1 ? siblings[0] : subject };
  }

  if (focus === "death") {
    const reply = member.deathDate
      ? `${subject.name} died in ${yearOf(member.deathDate)}.`
      : `No death date is saved for ${subject.name}.`;
    return { reply, actions: actionsFor(subject), anchor: subject, focus: subject };
  }

  if (focus === "birth") {
    return { reply: birthSentence(member), actions: actionsFor(subject), anchor: subject, focus: subject };
  }

  const died = member.deathDate ? ` Died in ${yearOf(member.deathDate)}.` : "";
  return {
    reply: `${subject.name} is in the tree. ${birthSentence(member)}${died} ${relationSentence(member, names)}`,
    actions: actionsFor(subject),
    anchor: subject,
    focus: subject,
  };
}
