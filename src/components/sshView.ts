import type { SshSession } from "../hooks/useSshSessions";

export interface SessionGroup {
  kind: "favorite" | "group" | "ungrouped";
  name: string;
  items: SshSession[];
}

// 会话列表的分组：收藏在最前，然后按分组名，没分组的垫底。
// 组内最近连过的在前。收藏的只出现在「收藏」里，不在原分组重复一遍
export function groupSessions(
  sessions: SshSession[],
  query: string,
  recent: (id: string) => number,
): SessionGroup[] {
  const q = query.trim().toLowerCase();
  const groups = new Map<string, SessionGroup>();
  for (const s of sessions) {
    const text = [s.name, s.host, s.group, s.user, s.environment].join(" ").toLowerCase();
    if (!text.includes(q)) continue;
    const name = s.group?.trim() ?? "";
    const kind = s.favorite ? "favorite" : name ? "group" : "ungrouped";
    const key = kind === "group" ? "group:" + name : kind;
    const group = groups.get(key) ?? { kind, name: kind === "group" ? name : "", items: [] };
    group.items.push(s);
    groups.set(key, group);
  }
  const rank = { favorite: 0, group: 1, ungrouped: 2 };
  const out = [...groups.values()].sort(
    (a, b) => rank[a.kind] - rank[b.kind] || a.name.localeCompare(b.name),
  );
  for (const g of out) g.items.sort((a, b) => recent(b.id) - recent(a.id));
  return out;
}
