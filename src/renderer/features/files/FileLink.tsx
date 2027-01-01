import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MAX_LINKS_PER_CHECK, fileReference, type FileTarget, type DocumentPath } from "@shared/review";
import type { FileScope } from "@shared/ipc";
import { useApp } from "../../stores/app";
import { toast } from "../../stores/ui";
import { invoke } from "../../lib/api";

type Candidate = { path: string; visible: boolean; update: (kind: FileTarget["kind"] | null) => void };

// Only check paths near the viewport. A long transcript can contain thousands
// of references, including repeated paths in collapsed tool output.
function linkChecks(profileId: string, scope: FileScope, openTarget: (target: FileTarget) => void) {
  const elements = new Map<Element, Candidate>();
  const pending = new Set<string>();
  const check = (paths: string[]) => invoke("files:references", { profileId, ...scope, paths });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  function schedule() {
    if (checking || timer || !pending.size || document.hidden) return;
    timer = setTimeout(flush, 40);
  }
  async function flush() {
    timer = undefined;
    if (document.hidden) return;
    const visible = new Set<string>();
    for (const c of elements.values()) if (c.visible) visible.add(c.path);
    const paths: string[] = [];
    for (const path of pending) {
      pending.delete(path);
      if (visible.has(path)) paths.push(path);
      if (paths.length === MAX_LINKS_PER_CHECK) break;
    }
    if (!paths.length) return;
    checking = true;
    const targets = await check(paths).catch(() => []);
    const results = new Map(paths.map((path, i) => [path, targets[i]?.kind ?? null]));
    for (const c of elements.values()) {
      const kind = results.get(c.path);
      if (c.visible && kind !== undefined) c.update(kind);
    }
    checking = false;
    schedule();
  }
  function refresh() {
    for (const c of elements.values()) if (c.visible) pending.add(c.path);
    schedule();
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const c = elements.get(entry.target);
        if (!c) continue;
        c.visible = entry.isIntersecting;
        if (c.visible) pending.add(c.path);
      }
      schedule();
    },
    { rootMargin: "180px" },
  );
  let request = 0;
  return {
    watch(el: Element, path: string, update: Candidate["update"]) {
      elements.set(el, { path, update, visible: false });
      observer.observe(el);
      return () => {
        elements.delete(el);
        observer.unobserve(el);
      };
    },
    start() {
      window.addEventListener("focus", refresh);
      document.addEventListener("visibilitychange", refresh);
      const interval = setInterval(refresh, 5000);
      return () => {
        request++;
        clearInterval(interval);
        clearTimeout(timer);
        timer = undefined;
        observer.disconnect();
        pending.clear();
        elements.clear();
        window.removeEventListener("focus", refresh);
        document.removeEventListener("visibilitychange", refresh);
      };
    },
    async open(path: string, line: number) {
      // A file can be removed or a grant revoked since the last visible check.
      const seq = ++request;
      const [target] = await check([path]).catch(() => []);
      if (seq !== request) return;
      if (target) openTarget({ ...target, line });
      else {
        for (const c of elements.values()) if (c.path === path) c.update(null);
        toast("warning", "Path no longer available", "The file or folder moved, was deleted or is no longer shared.");
      }
    },
  };
}

export const DocumentSource = createContext<DocumentPath | undefined>(undefined);
const Links = createContext<ReturnType<typeof linkChecks> | null>(null);
export function FileLinks({ sessionId, children }: { sessionId?: string; children: ReactNode }) {
  const profileId = useApp((s) => s.state?.activeProfile?.id);
  const checks = useMemo(
    () =>
      profileId && sessionId
        ? linkChecks(profileId, { sessionId }, (target) => window.dispatchEvent(new CustomEvent("pico-file", { detail: { sessionId, target } })))
        : null,
    [profileId, sessionId],
  );
  useEffect(() => checks?.start(), [checks]);
  return <Links.Provider value={checks}>{children}</Links.Provider>;
}

export function GroupFileLinks({
  profileId,
  groupId,
  open,
  children,
}: {
  profileId: string;
  groupId: string;
  open: (id: string, target: FileTarget) => void;
  children: ReactNode;
}) {
  const checks = useMemo(() => linkChecks(profileId, { profileId, groupId }, (target) => open("group:" + groupId, target)), [profileId, groupId, open]);
  useEffect(() => checks.start(), [checks]);
  return <Links.Provider value={checks}>{children}</Links.Provider>;
}

export function FileLink({ path, children, kind = "prose", offset }: { path: string; children?: ReactNode; kind?: "url" | "prose" | "tool"; offset?: number }) {
  const checks = useContext(Links);
  const source = useContext(DocumentSource);
  const ref = checks && fileReference(path, kind, source);
  const line = offset && Number.isSafeInteger(offset) && offset > 0 ? offset : (ref?.line ?? 1);
  const label = children ?? (offset ? path + ":" + line : path);
  return checks && ref ? (
    <CheckedLink key={ref.path} checks={checks} path={ref.path} line={line}>
      {label}
    </CheckedLink>
  ) : (
    <>{label}</>
  );
}
function CheckedLink({ checks, path, line, children }: { line: number; checks: ReturnType<typeof linkChecks>; path: string; children: ReactNode }) {
  const el = useRef<HTMLSpanElement>(null);
  const [kind, update] = useState<FileTarget["kind"] | null>(null);
  useEffect(() => checks.watch(el.current!, path, update), [checks, path]);
  return (
    <span ref={el}>
      {kind ? (
        <button
          type="button"
          className="file-ref"
          title={kind === "dir" ? "Open folder in Files · " + path : path}
          onClick={() => void checks.open(path, line)}
        >
          {children}
        </button>
      ) : (
        children
      )}
    </span>
  );
}
