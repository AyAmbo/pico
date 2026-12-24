import { confirmDialog } from "../components/dialogs";
import { toast } from "../stores/ui";
import { invoke } from "./api";

/**
 * Delete via the trash. Where the desktop has no trash (e.g. a removable drive) pico never deletes
 * permanently on its own: the user is asked first. Resolves to true when the item is gone.
 */
export async function deleteViaTrash(
  target: { channel: "session:delete"; payload: { sessionId: string } } | { channel: "profiles:delete"; payload: { id: string } },
  what: string,
): Promise<boolean> {
  const run = (permanent: boolean) =>
    target.channel === "session:delete"
      ? invoke("session:delete", { ...target.payload, permanent })
      : invoke("profiles:delete", { ...target.payload, permanent });
  try {
    await run(false);
    return true;
  } catch (err) {
    const msg = (err as Error).message;
    if (!msg.includes("TRASH_UNAVAILABLE")) {
      toast("error", "Delete failed", msg);
      return false;
    }
  }
  const ok = await confirmDialog({
    title: "Delete permanently?",
    message: `${what} cannot be moved to the trash here (for example on a removable drive). Delete it permanently? This cannot be undone.`,
    confirmLabel: "Delete permanently",
    danger: true,
  });
  if (!ok) return false;
  try {
    await run(true);
    return true;
  } catch (err) {
    toast("error", "Delete failed", (err as Error).message);
    return false;
  }
}
