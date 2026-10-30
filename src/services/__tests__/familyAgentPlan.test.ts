import { describe, expect, it } from "vitest";
import { lookupPeople } from "../familyAgent/answers";
import { describeMembers } from "../familyAgent/familyData";
import { classifyUserIntent, pickRememberedPerson } from "../familyAgent/intent";
import { birthYearToDate, parseAgentReply, parseModelJson, preparePlan } from "../familyAgent/plan";
import { FamilyMember } from "@/types";

describe("family agent plan", () => {
  it("turns a birth year into the first day of that year", () => {
    expect(birthYearToDate(1969)).toBe("1969-01-01");
    expect(birthYearToDate(undefined)).toBeUndefined();
  });

  it("keeps people and parent links from model JSON", () => {
    const plan = preparePlan({
      summary: "John and Jane",
      people: [
        { id: "john", firstName: "John", lastName: "Doe", gender: "male", birthYear: 1969, birthPlace: "Mogadishu, Somalia" },
        { id: "jane", firstName: "Jane", lastName: "Doe", gender: "female", birthYear: 1968 },
        { firstName: "Max", lastName: "Doe", gender: "unknown", birthYear: 1990 },
      ],
      relations: [
        { fromId: "john", toId: "jane", type: "spouse" },
        { fromId: "john", toId: "p3", type: "parent" },
        { fromId: "jane", toId: "john", type: "spouse" },
      ],
      story: { title: "The Doe family", content: "John married Jane." },
    });

    expect(plan.people).toHaveLength(3);
    expect(plan.people[2].id).toBe("p3");
    expect(plan.people[2].gender).toBe("other");
    expect(plan.relations).toEqual([
      { fromId: "john", toId: "jane", type: "spouse" },
      { fromId: "john", toId: "p3", type: "parent" },
    ]);
    expect(plan.story?.title).toBe("The Doe family");
  });

  it("keeps a chat answer and a data lookup separate from a family plan", () => {
    const answer = parseAgentReply(JSON.stringify({
      reply: "Let me check the tree.",
      lookup: "members",
      name: "Jane",
      plan: null,
    }));
    expect(answer.reply).toBe("Let me check the tree.");
    expect(answer.lookup).toEqual({ kind: "members", name: "Jane" });
    expect(answer.plan).toBeUndefined();
  });

  it("reads a plain how-to answer when the model skips JSON", () => {
    const answer = parseAgentReply("Open Family tree from the menu and drag a person to rearrange them.");
    expect(answer.reply).toContain("Family tree");
    expect(answer.plan).toBeUndefined();
  });

  it("looks up a person instead of preparing a new record", () => {
    expect(classifyUserIntent("Tell me about Adam Ahmed")).toEqual({
      mode: "lookup",
      kind: "members",
      name: "Adam Ahmed",
    });
    expect(classifyUserIntent("Who is Adam married to?")).toEqual({
      mode: "lookup",
      kind: "members",
      name: "Adam",
    });
    expect(classifyUserIntent("John Doe, born 1969 in Mogadishu. He married Jane Doe.").mode).toBe("add");
    expect(classifyUserIntent("How do I move people on the family tree?").mode).toBe("guide");
  });

  it("answers a person question from saved records", () => {
    const adam: FamilyMember = {
      id: "adam",
      firstName: "Adam",
      lastName: "Ahmed",
      birthDate: "1982-04-02",
      birthPlace: "Hargeisa",
      gender: "male",
      relations: [{ id: "rel", type: "spouse", personId: "amina" }],
    };
    const amina: FamilyMember = {
      id: "amina",
      firstName: "Amina",
      lastName: "Ahmed",
      gender: "female",
      relations: [],
    };
    const answer = describeMembers([adam, amina], "Adam");
    expect(answer).toContain("Adam Ahmed is in the tree.");
    expect(answer).toContain("Born 1982 in Hargeisa.");
    expect(answer).toContain("spouse of Amina Ahmed.");
    expect(answer).not.toContain("Add them");
    expect(describeMembers([adam], "Missing")).toBe("No one named Missing is in the tree.");
  });

  it("follows a spouse question back to the same person and links the profile", () => {
    expect(classifyUserIntent("Who is his wife?")).toMatchObject({ mode: "lookup", name: undefined });
    const adam: FamilyMember = {
      id: "adam",
      firstName: "Adam",
      lastName: "Ahmed",
      gender: "male",
      relations: [{ id: "rel", type: "spouse", personId: "amina" }],
    };
    const amina: FamilyMember = {
      id: "amina",
      firstName: "Amina",
      lastName: "Ahmed",
      gender: "female",
      relations: [],
    };
    const wife = lookupPeople([adam, amina], "Adam Ahmed", "spouse");
    expect(wife.reply).toContain("spouse of Amina Ahmed");
    expect(wife.actions.map((action) => action.to)).toContain("/family-member/amina");
    expect(wife.actions.some((action) => action.memberId === "amina" && action.to === "/family-tree")).toBe(true);
    const she = pickRememberedPerson("where was she born?", wife.focus, wife.anchor);
    expect(she?.name).toBe("Amina Ahmed");
    const he = pickRememberedPerson("where was he born?", wife.focus, wife.anchor);
    expect(he?.name).toBe("Adam Ahmed");
  });

  it("reads JSON wrapped in a model reply", () => {
    const plan = parseModelJson('Here is the family:\n```json\n{"summary":"One","people":[{"firstName":"Amina","lastName":"Ali","gender":"female"}]}\n```');
    expect(plan.people[0].firstName).toBe("Amina");
  });
});
