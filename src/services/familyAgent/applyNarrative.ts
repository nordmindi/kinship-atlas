import { familyMemberService } from "@/services/familyMemberService";
import { familyRelationshipManager } from "@/services/familyRelationshipManager";
import { storyService } from "@/services/storyService";
import { queryClient } from "@/lib/queryClient";
import { queryKeys } from "@/lib/queryKeys";
import { FamilyMember } from "@/types";
import { birthYearToDate, FamilyNarrativePlan } from "./plan";

export interface ApplyNarrativeResult {
  created: string[];
  reused: string[];
  linked: string[];
  errors: string[];
  storyTitle?: string;
}

function label(person: { firstName: string; lastName: string }): string {
  return `${person.firstName} ${person.lastName}`;
}

function samePerson(existing: FamilyMember, firstName: string, lastName: string, birthDate?: string): boolean {
  const sameName =
    existing.firstName.trim().toLowerCase() === firstName.toLowerCase() &&
    existing.lastName.trim().toLowerCase() === lastName.toLowerCase();
  if (!sameName) return false;
  if (!birthDate || !existing.birthDate) return true;
  return existing.birthDate.slice(0, 4) === birthDate.slice(0, 4);
}

export async function applyNarrative(plan: FamilyNarrativePlan): Promise<ApplyNarrativeResult> {
  const result: ApplyNarrativeResult = { created: [], reused: [], linked: [], errors: [] };
  const existing = await familyMemberService.getAllFamilyMembers();
  const ids = new Map<string, string>();

  for (const person of plan.people) {
    const birthDate = birthYearToDate(person.birthYear);
    const deathDate = birthYearToDate(person.deathYear);
    const match = existing.find((member) => samePerson(member, person.firstName, person.lastName, birthDate));
    if (match) {
      ids.set(person.id, match.id);
      result.reused.push(label(person));
      continue;
    }

    const created = await familyMemberService.createFamilyMember({
      firstName: person.firstName,
      lastName: person.lastName,
      gender: person.gender,
      birthDate,
      deathDate,
      birthPlace: person.birthPlace,
      bio: person.birthYear ? `Birth year recorded as ${person.birthYear}. The exact day was not given.` : undefined,
    });

    if (!created.success || !created.member) {
      result.errors.push(`${label(person)}: ${created.error ?? "could not be added"}`);
      continue;
    }
    ids.set(person.id, created.member.id);
    existing.push(created.member);
    result.created.push(label(person));
  }

  for (const relation of plan.relations) {
    const fromMemberId = ids.get(relation.fromId);
    const toMemberId = ids.get(relation.toId);
    if (!fromMemberId || !toMemberId) continue;
    const created = await familyRelationshipManager.createRelationshipSmart(
      fromMemberId,
      toMemberId,
      relation.type
    );
    if (created.success) {
      result.linked.push(relation.type);
    } else if (created.error && !/already exists/i.test(created.error)) {
      result.errors.push(created.error);
    }
  }

  if (plan.story && result.created.length + result.reused.length > 0) {
    const relatedMembers = [...ids.values()].map((familyMemberId) => ({
      familyMemberId,
      role: "participant" as const,
    }));
    const story = await storyService.createStory({
      title: plan.story.title,
      content: plan.story.content,
      relatedMembers,
    });
    if (story.success) result.storyTitle = plan.story.title;
    else if (story.error) result.errors.push(story.error);
  }

  await queryClient.invalidateQueries({ queryKey: queryKeys.familyMembers.all });
  await queryClient.invalidateQueries({ queryKey: queryKeys.stories.all });
  return result;
}

export function describeResult(result: ApplyNarrativeResult): string {
  const parts: string[] = [];
  if (result.created.length) parts.push(`Added ${result.created.join(", ")}.`);
  if (result.reused.length) parts.push(`Already in the tree: ${result.reused.join(", ")}.`);
  if (result.linked.length) parts.push(`Saved ${result.linked.length} connection${result.linked.length === 1 ? "" : "s"}.`);
  if (result.storyTitle) parts.push(`Saved the story “${result.storyTitle}”.`);
  if (result.errors.length) parts.push(result.errors.join(" "));
  return parts.join(" ") || "Nothing was added.";
}
