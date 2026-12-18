import type { TableParams } from "./params.ts";

// Browser-side request logic for the tables, kept free of React so it runs in plain tests.

/** Search waits this long after the last keystroke before asking the server. */
export const SEARCH_DEBOUNCE_MS = 700;

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms = SEARCH_DEBOUNCE_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: A | undefined;
  const fire = () => {
    const args = waiting;
    cancel();
    if (args) fn(...args);
  };
  const cancel = () => {
    clearTimeout(timer);
    timer = waiting = undefined;
  };
  return {
    call(...args: A) {
      clearTimeout(timer);
      waiting = args;
      timer = setTimeout(fire, ms);
    },
    /** Fire now if a call is waiting (Enter in the search box). */
    flush: fire,
    cancel,
  };
}

/**
 * One request at a time: starting a new one aborts the last, and an answer that arrives
 * after a newer request started is dropped (resolves to undefined) so stale rows never show.
 */
export function createLatest<T>() {
  let current: AbortController | undefined;
  return {
    async run(job: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
      current?.abort();
      const mine = (current = new AbortController());
      try {
        const result = await job(mine.signal);
        return mine === current ? result : undefined;
      } catch (e) {
        if (mine !== current || mine.signal.aborted) return undefined;
        throw e;
      }
    },
    cancel() {
      current?.abort();
      current = undefined;
    },
  };
}

/**
 * Keeps what a table shows in step with what the reader asked for. `want` is called whenever
 * the wanted state changes: it starts a request unless that state is already on screen,
 * and either way any older request stops counting.
 */
export function createSync<T>() {
  const latest = createLatest<T>();
  return {
    want(key: string, shownKey: string, job: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
      // Back to what is on screen (Next, then straight back): the request in flight must not land on top of it.
      if (key === shownKey) {
        latest.cancel();
        return Promise.resolve(undefined);
      }
      return latest.run(job);
    },
    cancel: latest.cancel,
  };
}

/** The request for one page of a table, or (with `facet`) for one column's filter choices. */
export function tableUrl(table: string, p: TableParams, facet?: { column: string; oq: string; offset: number }): string {
  const sp = new URLSearchParams({ machine: p.machine, page: String(p.page), size: String(p.size), dir: p.dir });
  if (p.key) sp.set("key", p.key);
  if (p.sort) sp.set("sort", p.sort);
  for (const [key, values] of Object.entries(p.filters)) for (const v of values) sp.append(`f.${key}`, v);
  for (const [key, text] of Object.entries(p.text ?? {})) if (text) sp.set(`t.${key}`, text);
  for (const [key, { ge, le }] of Object.entries(p.range ?? {})) {
    if (ge) sp.set(`ge.${key}`, ge);
    if (le) sp.set(`le.${key}`, le);
  }
  if (facet) {
    sp.set("column", facet.column);
    sp.set("oq", facet.oq);
    sp.set("offset", String(facet.offset));
  }
  return `/api/tables/${table}${facet ? "/facets" : ""}?${sp}`;
}

/** The last page that exists for a total; never below 1. */
export const clampPage = (page: number, size: number, total: number) => Math.max(1, Math.min(page, Math.ceil(total / size)));
