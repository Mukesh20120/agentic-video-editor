import type { JobRecord } from './queue';

export type ServerEvent =
  | { kind: 'job'; job: JobRecord }
  | { kind: 'project'; projectId: string };

export type ServerEventListener = (event: ServerEvent) => void;

/** In-memory per-project pub/sub (feeds SSE). `publish` never throws, even if a subscriber does. */
export class EventBus {
  private readonly subs = new Map<string, Set<ServerEventListener>>();

  publish(projectId: string, event: ServerEvent): void {
    const set = this.subs.get(projectId);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(event); } catch { /* a broken subscriber must not break the publisher */ }
    }
  }

  subscribe(projectId: string, fn: ServerEventListener): () => void {
    let set = this.subs.get(projectId);
    if (!set) { set = new Set(); this.subs.set(projectId, set); }
    set.add(fn);
    return () => {
      const s = this.subs.get(projectId);
      if (!s) return;
      s.delete(fn);
      if (s.size === 0) this.subs.delete(projectId);
    };
  }

  /** Number of live subscribers for a project (diagnostics / tests). */
  subscriberCount(projectId: string): number {
    return this.subs.get(projectId)?.size ?? 0;
  }
}
