import { join } from "node:path";
import { existsSync } from "node:fs";
import type { TaskRequest, TaskReport } from "@shared/types";
import { readJsonRaw, writeJson } from "../core/json-store";
import { newId } from "../app/paths";
import { logger } from "../core/log";
import type { SessionController } from "./controller";
import type { SessionService } from "./session-service";
import { snapshotProject } from "./side-project";

const file = (dir: string) => join(dir, "task-reports.json");
const log = logger("tasks");
type Active = { source: SessionController; dir: string; report: TaskReport; archive: boolean };
const marker = (id: string) => "[Pico task " + id + "]";

// Only a user action starts work. Persisted records are for display only,
// so importing a profile can never enqueue jobs or archive another session.
export class TaskBoard {
  private active = new Map<SessionController, Active>();
  constructor(private sessions: SessionService) {}
  private read(dir: string) {
    const saved = readJsonRaw<TaskReport[]>(file(dir));
    if (!Array.isArray(saved)) return [];
    return saved.filter(
      (r) =>
        r &&
        typeof r.id === "string" &&
        typeof r.title === "string" &&
        typeof r.target === "string" &&
        typeof r.createdAt === "number" &&
        ["running", "completed", "interrupted", "failed"].includes(r.status) &&
        (!r.result || typeof r.result === "string"),
    );
  }
  list(c: SessionController): TaskReport[] {
    const active = new Set([...this.active.values()].filter((a) => a.dir === c.paths.dir).map((a) => a.report.id));
    return this.read(c.paths.dir).map((r) => (r.status === "running" && !active.has(r.id) ? { ...r, status: "interrupted" } : r));
  }
  private save({ dir, report }: Active) {
    if (!existsSync(dir)) return;
    const rows = this.read(dir).filter((r) => r.id !== report.id);
    writeJson(
      file(dir),
      [report, ...rows].sort((a, b) => b.createdAt - a.createdAt),
      0o600,
    );
  }
  async start(input: TaskRequest) {
    const source = this.sessions.controller(input.sessionId);
    if (!input.text || source.meta.archived || source.meta.runtime !== "container") throw Error("Choose an active container session and enter a task.");
    const check = () => {
      if (!this.sessions.isCurrent(source)) throw Error("The source session closed.");
    };
    let target: SessionController;
    if (input.target) {
      target = this.sessions.controller(input.target);
      if (
        target === source ||
        target.meta.runtime !== "container" ||
        target.meta.archived ||
        target.draft ||
        target.summary().workInProgress ||
        !["stopped", "finished", "idle", "interrupted"].includes(target.status) ||
        this.active.has(target)
      )
        throw Error("Choose a different idle container session without a draft.");
    } else {
      const child = await this.sessions.create(
        {
          title: "Task · " + input.text.slice(0, 90),
          runtime: "container",
          like: { id: source.meta.id, model: !input.model, network: true, template: true, tools: true, resources: true, folders: input.folders },
        },
        input.copyWorkspace ? async (paths) => snapshotProject(source.paths.workspace, paths.workspace, check) : undefined,
      );
      check();
      target = this.sessions.controller(child.id);
    }
    const task: Active = {
      source,
      dir: source.paths.dir,
      archive: !input.target && input.archive,
      report: { id: newId(), target: target.meta.id, temporary: !input.target, title: input.text.slice(0, 200), status: "running", createdAt: Date.now() },
    };
    this.save(task);
    this.active.set(target, task);
    try {
      if (!input.target) {
        if (input.model) await target.changeModel({ type: "set_model", ...input.model });
        if (input.thinking) await target.changeModel({ type: "set_thinking_level", level: input.thinking });
        check();
        const access = this.sessions.access!;
        const parent = access.store.settings(source.meta.id);
        if (input.inheritInstructions || input.instructions) {
          const base = input.inheritInstructions ? parent : access.store.data.defaults;
          const instructions = [!base.instructionsPaused && base.instructions, input.instructions].filter(Boolean).join("\n\n");
          access.edit({
            kind: "policy",
            sessionId: target.meta.id,
            patch: { instructions, basePrompt: base.instructionsPaused ? "" : base.basePrompt, instructionsPaused: false },
          });
        }
      }
      check();
      if (this.active.get(target) !== task) throw Error("The target session stopped.");
      await target.prompt(marker(task.report.id) + " Complete this task and return a final report to the user.\n\n" + input.text, undefined, "followUp");
    } catch (error) {
      if (this.active.get(target) === task) this.finish(target, false, true);
      throw error;
    }
    return task.report;
  }
  finish(target: SessionController, aborted: boolean, failed = false) {
    const task = this.active.get(target);
    if (!task) return;
    this.active.delete(target);
    try {
      const result = aborted || failed ? undefined : target.taskResult(marker(task.report.id));
      task.report = { ...task.report, status: aborted ? "interrupted" : result ? "completed" : "failed", result, finishedAt: Date.now() };
      this.save(task);
      if (this.sessions.isCurrent(task.source))
        task.source.notice("Delegated task " + task.report.status + " · " + task.report.title + ". Open Delegate task & reports to review.");
      if (result && task.archive)
        setImmediate(() => {
          if (!this.sessions.isCurrent(target) || this.active.has(target) || target.draft || target.status !== "finished" || target.summary().workInProgress)
            return;
          try {
            this.sessions.update(target.meta.id, { archived: true });
          } catch {
            log.warn("Could not archive temporary task session.");
          }
        });
    } catch {
      log.warn("Could not save task report. The worker transcript is still available.");
    }
  }
}
