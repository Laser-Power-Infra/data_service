import { useCallback, useState } from "react";
import { ApiError } from "./api";

/** Runs an async action, keeps its error text for inline display, and calls `after` on success. */
export function useAction(after?: () => unknown) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setBusy(true);
      setError("");
      try {
        await fn();
        await after?.();
        return true;
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Something went wrong.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [after],
  );
  return { error, busy, run, clear: () => setError("") };
}
