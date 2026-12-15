import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import type { ChatVisit } from "./history";
import {
  combineVisits,
  restoreVisits,
  visitKey,
  line,
  localSnippets,
  mergeSnippets,
  type Snippets,
} from "./recent-model";

const key = "desktop.chat.recent-visits.v1";
export const useVisits = create<ChatVisit[]>(() => []);
export const useSnippets = create<Record<string, Snippets>>(() => ({}));
let ready: Promise<void> | undefined;
let writes = Promise.resolve();
let waiting: ReturnType<typeof setTimeout> | undefined;
const versions = new Map<string, string>();
const requests = new Map<string, ChatVisit>();
const running = new Set<string>();
const changedTails = new Set<string>();
const lastRewind = new Map<string, unknown>();

function apply(id: string, snippets: Snippets) {
  if (!useVisits.getState().some((v) => visitKey(v) === id)) return;
  const prev = useSnippets.getState()[id] ?? {};
  const merged = mergeSnippets(prev, snippets);
  if (merged !== prev) useSnippets.setState({ [id]: merged });
}

export function agentFor(session: SessionState | undefined, agentId: string) {
  return session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
}

async function refresh(visit: ChatVisit, id: string) {
  const { serverId, agentId } = visit;
  const session = useSessionStore.getState().sessions[serverId];
  const client = session?.client;
  const agent = agentFor(session, agentId);
  if (!client?.isConnected || !agent || agent.archivedAt) return;
  const rewind = session?.agentTimelineLatestRewind.get(agentId);
  const page = await client.fetchAgentTimeline(agentId, {
    direction: "tail",
    projection: "projected",
    wholeTurns: false,
    limit: 24,
    timeout: 8000,
  });
  const current = useSessionStore.getState().sessions[serverId];
  if (
    current?.client !== client ||
    current.agentTimelineLatestRewind.get(agentId) !== rewind ||
    page.agentId !== agentId ||
    page.error ||
    page.reset ||
    page.gap ||
    page.staleCursor ||
    page.projection !== "projected"
  )
    return;
  const snippets: Snippets = {};
  for (const { timestamp, item } of page.entries) {
    if (item.type === "user_message")
      snippets.sent = line(item.text, Date.parse(timestamp));
    if (item.type === "assistant_message" && item.text.trim())
      snippets.reply = line(item.text, Date.parse(timestamp));
  }
  apply(id, snippets);
}

export function ensurePreview(visit: ChatVisit) {
  const id = visitKey(visit);
  const session = useSessionStore.getState().sessions[visit.serverId];
  if (
    !session?.client?.isConnected ||
    running.has(id) ||
    useSnippets.getState()[id]?.sent ||
    session.agentStreamTail.get(visit.agentId)?.length
  )
    return;
  requests.set(id, visit);
  drain();
}

function drain() {
  for (const [id, visit] of requests) {
    if (running.size >= 2) break;
    if (running.has(id)) continue;
    requests.delete(id);
    running.add(id);
    void refresh(visit, id)
      .catch(() => versions.delete(id))
      .finally(() => {
        running.delete(id);
        drain();
      });
  }
}

function collect() {
  waiting = undefined;
  const { sessions } = useSessionStore.getState();
  const visits = useVisits.getState();
  for (const visit of visits) {
    const id = visitKey(visit);
    const session = sessions[visit.serverId];
    const agent = agentFor(session, visit.agentId);
    if (!session || !agent || agent.archivedAt) continue;
    const rewind = session.agentTimelineLatestRewind.get(visit.agentId);
    if (rewind !== lastRewind.get(id)) {
      lastRewind.set(id, rewind);
      changedTails.add(id);
      versions.delete(id);
      useSnippets.setState({ [id]: {} });
    }
    const tail = session.agentStreamTail.get(visit.agentId);
    if (changedTails.delete(id) && tail) {
      apply(id, localSnippets(tail));
    }
    const version = [
      session.clientGeneration,
      agent.updatedAt.getTime(),
      agent.lastActivityAt.getTime(),
      agent.status,
      agent.turn.phase,
    ].join("/");
    if (versions.get(id) === version || !session.client?.isConnected) continue;
    const previous = versions.get(id);
    versions.set(id, version);
    // Live text already arrives for the focused chat. Read only one bounded page on a
    // background completion or cold restore, never a page per streaming chunk.
    if (
      (!previous && !tail?.length && visits.indexOf(visit) < 5) ||
      (previous &&
        visit !== visits[0] &&
        agent.turn.phase === "idle" &&
        agent.status !== "running")
    ) {
      requests.set(id, visit);
    }
  }
  drain();
}
function schedule() {
  if (!waiting) waiting = setTimeout(collect, 160);
}
function update(visits: ChatVisit[]) {
  const keep = new Set(visits.map(visitKey));
  for (const id of versions.keys()) if (!keep.has(id)) versions.delete(id);
  for (const id of changedTails) if (!keep.has(id)) changedTails.delete(id);
  for (const id of keep) changedTails.add(id);
  for (const id of lastRewind.keys()) if (!keep.has(id)) lastRewind.delete(id);
  for (const id of requests.keys()) if (!keep.has(id)) requests.delete(id);
  const snippets = useSnippets.getState();
  if (Object.keys(snippets).some((id) => !keep.has(id)))
    useSnippets.setState(
      Object.fromEntries(
        Object.entries(snippets).filter(([id]) => keep.has(id))
      ),
      true
    );
  useVisits.setState(visits, true);
  schedule();
}

async function restore() {
  useSessionStore.subscribe((state, previous) => {
    if (state.sessions === previous.sessions) return;
    for (const visit of useVisits.getState()) {
      const session = state.sessions[visit.serverId];
      const prev = previous.sessions[visit.serverId];
      if (!session || session === prev) continue;
      const tail = session.agentStreamTail.get(visit.agentId);
      if (tail && tail !== prev?.agentStreamTail.get(visit.agentId))
        changedTails.add(visitKey(visit));
    }
    schedule();
  });
  const stored = await AsyncStorage.getItem(key).catch(() => null);
  update(combineVisits(useVisits.getState(), restoreVisits(stored)));
}

export function rememberVisit(visit: ChatVisit) {
  ready ??= restore();
  const prev = useVisits.getState();
  if (
    prev[0] &&
    visitKey(prev[0]) === visitKey(visit) &&
    prev[0].workspaceId === visit.workspaceId
  )
    return;
  update(combineVisits([visit], prev));
  writes = writes
    .then(async () => {
      await ready;
      return AsyncStorage.setItem(key, JSON.stringify(useVisits.getState()));
    })
    .catch(() => console.warn("Could not persist recent chat IDs"));
}
