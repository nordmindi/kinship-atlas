import { FormEvent, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Loader2, Mic, Send, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFamilyTree } from "@/contexts/FamilyTreeContext";
import { applyNarrative, describeResult } from "@/services/familyAgent/applyNarrative";
import { chatWithAgent } from "@/services/familyAgent/chat";
import { RememberedPerson } from "@/services/familyAgent/intent";
import { FamilyNarrativePlan } from "@/services/familyAgent/plan";

interface AgentAction {
  label: string;
  to: string;
  memberId?: string;
}

interface SpeechResultList {
  readonly length: number;
  [index: number]: { readonly [index: number]: { transcript: string } };
}

interface SpeechEvent {
  results: SpeechResultList;
}

interface SpeechRecognizer {
  lang: string;
  interimResults: boolean;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type AgentMessage = {
  role: "user" | "agent";
  text: string;
  plan?: FamilyNarrativePlan;
  applied?: boolean;
  actions?: AgentAction[];
  anchor?: RememberedPerson;
  focus?: RememberedPerson;
};

function speechRecognizer(): SpeechRecognizer | null {
  const host = window as Window & {
    SpeechRecognition?: new () => SpeechRecognizer;
    webkitSpeechRecognition?: new () => SpeechRecognizer;
  };
  const Ctor = host.SpeechRecognition ?? host.webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

function answerText(reply: string, plan?: FamilyNarrativePlan): string {
  if (!plan) return reply;
  const preview = planPreview(plan);
  if (!reply.trim() || preview.startsWith(reply.trim())) return preview;
  return `${reply.trim()}\n\n${preview}`;
}

function planPreview(plan: FamilyNarrativePlan): string {
  const people = plan.people
    .map((person) => {
      const when = person.birthYear ? `, born ${person.birthYear}` : "";
      const where = person.birthPlace ? ` in ${person.birthPlace}` : "";
      return `${person.firstName} ${person.lastName}${when}${where}`;
    })
    .join("; ");
  const links = plan.relations.length
    ? `${plan.relations.length} connection${plan.relations.length === 1 ? "" : "s"}`
    : "no connections yet";
  return `${plan.summary}\n\n${people}\n\n${links}. Add them to the tree if this looks right.`;
}

const FamilyAgentPanel = () => {
  const { user, canWrite } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { setSelectedMemberId } = useFamilyTree();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [messages, setMessages] = useState<AgentMessage[]>([
    {
      role: "agent",
      text: "Ask how Kinship Atlas works, or ask about the people and stories already saved. You can also describe a family in ordinary words and I will prepare them for the tree.",
    },
  ]);
  const scroller = useRef<HTMLDivElement>(null);
  const recognizer = useRef<SpeechRecognizer | null>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages, open]);

  if (!user || pathname === "/auth") return null;

  const push = (message: AgentMessage) => setMessages((current) => [...current, message]);

  const ask = async (note: string) => {
    const text = note.trim();
    if (!text || busy) return;
    setDraft("");
    const history = [...messages, { role: "user" as const, text }];
    setMessages(history);
    setBusy(true);
    try {
      const remembered = [...history].reverse().find((message) => message.anchor || message.focus);
      const answer = await chatWithAgent(
        history.map((message) => ({
          role: message.role === "user" ? "user" : "assistant",
          content: message.text,
        })),
        { canWrite, page: pathname, anchor: remembered?.anchor, focus: remembered?.focus }
      );
      push({
        role: "agent",
        text: answerText(answer.reply, answer.plan),
        plan: answer.plan,
        actions: answer.actions,
        anchor: answer.anchor,
        focus: answer.focus,
      });
    } catch (error) {
      push({ role: "agent", text: error instanceof Error ? error.message : "The local model could not read that note." });
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (index: number, plan: FamilyNarrativePlan) => {
    setMessages((current) => current.map((message, item) => (item === index ? { ...message, applied: true } : message)));
    setBusy(true);
    try {
      const result = await applyNarrative(plan);
      push({ role: "agent", text: describeResult(result) });
    } catch (error) {
      push({ role: "agent", text: error instanceof Error ? error.message : "Those records could not be saved." });
    } finally {
      setBusy(false);
    }
  };

  const toggleMic = () => {
    if (listening) {
      recognizer.current?.stop();
      setListening(false);
      return;
    }
    const next = speechRecognizer();
    if (!next) {
      push({ role: "agent", text: "This browser cannot take dictation. Type the note instead." });
      return;
    }
    next.lang = navigator.language || "en-US";
    next.interimResults = false;
    next.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript ?? "";
      setDraft((current) => (current ? `${current} ${transcript}` : transcript));
    };
    next.onerror = () => setListening(false);
    next.onend = () => setListening(false);
    recognizer.current = next;
    next.start();
    setListening(true);
  };

  const openAction = (action: AgentAction) => {
    if (action.memberId) setSelectedMemberId(action.memberId);
    navigate(action.to);
    setOpen(false);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void ask(draft);
  };

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-2">
      {open && (
        <section className="flex h-[32rem] w-[22rem] max-w-[calc(100vw-2rem)] flex-col rounded-xl border bg-background shadow-xl">
          <header className="flex items-center justify-between border-b px-3 py-2">
            <div>
              <p className="text-sm font-medium">Family agent</p>
              <p className="text-xs text-muted-foreground">Local model on this computer</p>
            </div>
            <Button variant="ghost" size="icon" onClick={() => setOpen(false)} aria-label="Close family agent">
              <X className="h-4 w-4" />
            </Button>
          </header>
          <div ref={scroller} className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
            {messages.map((message, index) => (
              <div key={`${message.role}-${index}`} className={message.role === "user" ? "text-right" : "text-left"}>
                <div className={`inline-block max-w-[95%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${message.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted"}`}>
                  {message.text}
                </div>
                {message.actions && message.actions.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {message.actions.map((action) => (
                      <Button key={`${action.to}-${action.label}`} size="sm" variant="outline" onClick={() => openAction(action)}>
                        {action.label}
                      </Button>
                    ))}
                  </div>
                )}
                {canWrite && message.plan && !message.applied && (
                  <Button className="mt-2" size="sm" disabled={busy} onClick={() => void confirm(index, message.plan as FamilyNarrativePlan)}>
                    Add to family tree
                  </Button>
                )}
              </div>
            ))}
            {busy && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Working</p>}
          </div>
          <form onSubmit={submit} className="space-y-2 border-t p-3">
            <Textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Ask about the tree, or describe a family to add"
              rows={3}
              disabled={busy}
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant={listening ? "default" : "outline"} size="icon" onClick={toggleMic} aria-label="Dictate a family note">
                <Mic className="h-4 w-4" />
              </Button>
              <Button type="submit" disabled={busy || !draft.trim()}>
                <Send className="mr-2 h-4 w-4" />
                Send
              </Button>
            </div>
          </form>
        </section>
      )}
      <Button onClick={() => setOpen((current) => !current)} className="shadow-lg">
        <Sparkles className="mr-2 h-4 w-4" />
        Family agent
      </Button>
    </div>
  );
};

export default FamilyAgentPanel;
