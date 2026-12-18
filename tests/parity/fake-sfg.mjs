// A stand-in for the SFG Data API, for testing a job with no secrets: GET /<table>?limit&offset -> rows of a fixtures file.
//   node fake-sfg.mjs [fixtures.json] [port]      a fixtures file is { "<table>": [ {row}, ... ] }
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const tables = JSON.parse(readFileSync(process.argv[2] ?? new URL("./fixtures.json", import.meta.url), "utf8"));
const port = Number(process.argv[3] ?? 8090);
createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const rows = tables[url.pathname.slice(1)];
  if (!rows) return res.writeHead(404).end("no such table");
  const [limit, offset] = [Number(url.searchParams.get("limit") ?? 50000), Number(url.searchParams.get("offset") ?? 0)];
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(rows.slice(offset, offset + limit)));
}).listen(port, () => console.log(`fake SFG Data API on :${port}`));
