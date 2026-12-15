export interface ChatVisit {
  serverId: string;
  workspaceId: string;
  agentId: string;
}

function same(a: ChatVisit | undefined, b: ChatVisit) {
  return a?.serverId === b.serverId && a.agentId === b.agentId;
}

// Only focused chats enter this session's history. Traversal never appends a new visit.
export function createChatHistory(limit = 100) {
  const visits: ChatVisit[] = [];
  let index = -1;
  function record(visit: ChatVisit) {
    if (same(visits[index], visit)) {
      visits[index] = visit;
      return;
    }
    visits.splice(index + 1, visits.length, visit);
    if (visits.length > limit) visits.shift();
    index = visits.length - 1;
  }
  function move(
    delta: -1 | 1,
    available: (item: ChatVisit) => boolean = () => true
  ) {
    for (let i = index + delta; i >= 0 && i < visits.length; i += delta) {
      const candidate = visits[i];
      if (!same(visits[index], candidate) && available(candidate)) {
        index = i;
        return candidate;
      }
    }
    return null;
  }
  return { record, move };
}

export function adjacentChatTab(
  tabs: readonly { tabId: string; target: { kind: string } }[],
  active: string,
  delta: -1 | 1
) {
  const chats = tabs.filter((tab) => tab.target.kind === "agent");
  const index = chats.findIndex((tab) => tab.tabId === active);
  if (index === -1 || chats.length < 2) return null;
  return chats[(index + delta + chats.length) % chats.length].tabId;
}
