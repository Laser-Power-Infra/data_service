// Gives every Node + Prisma script a dry run without touching the script:
//   node --import /app/jobs/node-dry/register.mjs scripts/x.ts          (cwd = the app, where prisma/schema.prisma is)
// Does nothing unless DRY_RUN=1. Then: every Prisma write is put in the report (DRY_PLAN) and NOT done, and every
// console line is put in the report too. Reads go to the real database. README, "Migrating a script".
import { registerHooks } from "node:module";


if (process.env.DRY_RUN === "1") {
  const dry = new URL("./dry.mjs", import.meta.url).href;
  const WRAP = "?dry-wrap";
  // The script's own imports of the Prisma client and its Neon adapter get ours instead, which wrap the real ones.
  const client = (real) => `export * from ${JSON.stringify(real)};
import { PrismaClient as Real } from ${JSON.stringify(real)};
import { wrapClient } from ${JSON.stringify(dry)};
export const PrismaClient = wrapClient(Real);`;
  const adapter = (real, name) => `export * from ${JSON.stringify(real)};
import { ${name} as Real } from ${JSON.stringify(real)};
import { wrapAdapter } from ${JSON.stringify(dry)};
export const ${name} = wrapAdapter(Real, ${JSON.stringify(name)});`;
  const ADAPTERS = { "@prisma/adapter-neon": "PrismaNeon", "@prisma/adapter-pg": "PrismaPg" };

  registerHooks({
    resolve(specifier, context, next) {
      const found = next(specifier, context);
      const inside = context.parentURL?.endsWith(WRAP) || context.parentURL === dry || context.parentURL?.endsWith("/dry-test-pg.cjs");
      if (!inside && (found.url.endsWith("/generated/prisma/client.ts") || ADAPTERS[specifier])) return { ...found, url: found.url + WRAP + (ADAPTERS[specifier] ? `=${ADAPTERS[specifier]}` : "") };
      return found;
    },
    load(url, context, next) {
      const at = url.indexOf(WRAP);
      if (at < 0) return next(url, context);
      const [real, name] = [url.slice(0, at), url.slice(at + WRAP.length + 1)];
      return { format: "module", shortCircuit: true, source: name ? adapter(real, name) : client(real) };
    },
  });
  // The console is wrapped at once, before the script's first line runs.
  await import(dry);
}

