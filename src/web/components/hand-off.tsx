import * as React from "react";
import { ArrowLeftRight, Search } from "lucide-react";
import type { SessionListItem, SourceAgent } from "../../types";
import { captureSession, fetchSessions } from "@/lib/api";
import { AGENT_ORDER, AGENTS, agentName } from "@/lib/agents";
import { useData } from "@/lib/data";
import { tildePath, timeAgo } from "@/lib/format";
import { navigate } from "@/lib/router";
import { cn } from "@/lib/utils";
import { AgentLogo } from "@/components/agent-logo";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Spinner, Switch } from "@/components/ui/misc";
import { useCopyLater, useToast } from "@/components/ui/toast";

const HandOffContext = React.createContext<() => void>(() => undefined);

/** Opens the session picker from anywhere in the app. */
export function useHandOff(): () => void {
  return React.useContext(HandOffContext);
}

export function HandOffProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const show = React.useCallback(() => setOpen(true), []);
  const close = React.useCallback(() => setOpen(false), []);
  return (
    <HandOffContext.Provider value={show}>
      {children}
      <HandOffDialog open={open} onClose={close} />
    </HandOffContext.Provider>
  );
}

export function HandOffButton({ variant = "primary" }: { variant?: "primary" | "secondary" }) {
  const open = useHandOff();
  return (
    <Button variant={variant} onClick={open}>
      <ArrowLeftRight /> Hand off a session
    </Button>
  );
}

const keyOf = (session: SessionListItem) => `${session.source}:${session.id}`;

/** Pick a session from any agent; one click captures it and copies the handoff. */
function HandOffDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { reload } = useData();
  const notify = useToast();
  const copyLater = useCopyLater();
  const [sessions, setSessions] = React.useState<SessionListItem[]>();
  const [error, setError] = React.useState<string>();
  const [query, setQuery] = React.useState("");
  const [agent, setAgent] = React.useState<SourceAgent>();
  const [includeTranscript, setIncludeTranscript] = React.useState(true);
  const [busy, setBusy] = React.useState<string>();

  React.useEffect(() => {
    if (!open) return;
    let live = true;
    setSessions(undefined);
    setError(undefined);
    setQuery("");
    setAgent(undefined);
    fetchSessions().then(
      (next) => live && setSessions(next),
      (loadError: unknown) => live && setError(loadError instanceof Error ? loadError.message : "Couldn’t list sessions")
    );
    return () => {
      live = false;
    };
  }, [open]);

  const agents = AGENT_ORDER.filter((source) => sessions?.some((session) => session.source === source));
  const visible = React.useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (sessions || []).filter((session) => {
      if (agent && session.source !== agent) return false;
      const haystack = `${session.title || ""} ${session.cwd || ""} ${session.id} ${agentName(session.source)}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
  }, [sessions, query, agent]);

  async function handOff(session: SessionListItem) {
    if (busy) return;
    setBusy(keyOf(session));
    setError(undefined);
    try {
      const capture = captureSession(session, includeTranscript);
      const copied = await copyLater(capture.then((result) => result.markdown));
      const { handoff } = await capture;
      await reload();
      onClose();
      navigate(`/handoffs/${handoff.id}`);
      notify(copied ? "Handoff copied. Paste it into the next agent." : "Handoff saved. Press Copy handoff to copy it.");
    } catch (captureError) {
      setError(captureError instanceof Error ? captureError.message : "Couldn’t hand off this session");
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} label="Hand off a session" className="max-w-2xl">
      <div className="flex items-center gap-2.5 border-b border-border px-4">
        <Search className="size-4 shrink-0 text-faint" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Which session? Search by title, folder, or id"
          aria-label="Search sessions"
          className="h-12 w-full bg-transparent text-[14.5px] outline-none placeholder:text-faint"
        />
      </div>
      {agents.length > 1 && (
        <div role="radiogroup" aria-label="Agent" className="flex flex-wrap gap-1 border-b border-border px-3 py-2">
          {[undefined, ...agents].map((source) => (
            <button
              key={source || "all"}
              role="radio"
              aria-checked={agent === source}
              onClick={() => setAgent(source)}
              className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium", agent === source ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}
            >
              {source && <AgentLogo source={source} size={14} />}
              {source ? AGENTS[source].name : "All"}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="border-b border-border bg-bad/10 px-4 py-2 text-[13px] text-bad">
          {error}
        </p>
      )}
      <ul className="min-h-[160px] flex-1 overflow-y-auto p-1.5" aria-busy={!sessions && !error}>
        {!sessions && !error && (
          <li className="grid h-40 place-items-center">
            <Spinner />
          </li>
        )}
        {visible.map((session) => (
          <li key={keyOf(session)}>
            <button
              onClick={() => void handOff(session)}
              disabled={Boolean(busy)}
              className="group flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left hover:bg-hover focus-visible:bg-hover disabled:opacity-60"
            >
              <AgentLogo source={session.source} size={18} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{session.title || "Untitled session"}</span>
                <span className="block truncate text-[12px] text-faint" title={session.cwd}>
                  {session.cwd ? tildePath(session.cwd) : "Unknown folder"}
                </span>
              </span>
              <span className="shrink-0 text-[12px] text-faint group-hover:hidden group-focus-visible:hidden">{busy === keyOf(session) ? <Spinner /> : timeAgo(session.updatedAt)}</span>
              <span className="hidden shrink-0 text-[12px] font-medium group-hover:inline group-focus-visible:inline">{busy === keyOf(session) ? <Spinner /> : "Copy handoff"}</span>
            </button>
          </li>
        ))}
        {sessions && !visible.length && <li className="px-3 py-10 text-center text-[13px] text-faint">{sessions.length ? "No sessions match." : "No Codex, Claude Code, Gemini CLI, or Antigravity sessions on this machine yet."}</li>}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-subtle px-4 py-2.5">
        <Switch checked={includeTranscript} onChange={setIncludeTranscript} label="Include recent transcript" />
        <span className="text-[12px] text-faint">Secrets are redacted before anything is saved or copied.</span>
      </div>
    </Dialog>
  );
}
