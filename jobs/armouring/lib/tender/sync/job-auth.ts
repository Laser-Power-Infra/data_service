import { createHash, timingSafeEqual } from "node:crypto";

const hash = (s: string) => createHash("sha256").update(s).digest();

/** Compared in constant time. No secret set = closed. */
export const sameSecret = (given: string | null | undefined, secret: string | undefined) => !!secret && !!given && timingSafeEqual(hash(given), hash(secret));

/** Bearer JOB_SECRET (as app/api/jobs/master-sheets). */
export const jobAuthorized = (req: Request) => sameSecret(req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1], process.env.JOB_SECRET);

export const unauthorized = () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 });

/** Credential probe for the scheduler: checks the secret, runs nothing. */
export const probe = (req: Request) => (jobAuthorized(req) ? Response.json({ ok: true, auth: "ok" }) : unauthorized());
