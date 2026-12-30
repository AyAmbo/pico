/** Order changes to one session. Invalidation is synchronous even when Stop
 * itself has to wait for the current Podman or pi operation to finish. */
export class SessionLifecycle {
  private queue = Promise.resolve();
  private revision = 0;
  private count = 0;
  get pending() {
    return this.count;
  }
  get epoch() {
    return this.revision;
  }
  get settled() {
    return this.queue;
  }
  invalidate() {
    this.revision++;
  }
  run<T>(operation: () => Promise<T>): Promise<T> {
    this.count++;
    const result = this.queue.then(operation);
    this.queue = result.then(
      () => {
        this.count--;
      },
      () => {
        this.count--;
      },
    );
    return result;
  }
  check(epoch: number, valid: boolean) {
    if (this.revision !== epoch || !valid) throw Error("Session start cancelled.");
  }
}
