import { createApp } from "./app.js";
import { assertAiConfigured, config } from "./config.js";
import { createDb } from "./db/index.js";
import { IngestQueue } from "./ingest/pipeline.js";

assertAiConfigured();

const db = await createDb();
const queue = new IngestQueue(db);
await queue.resume();
await db.query(`DELETE FROM sessions WHERE expires_at < now()`);

const server = createApp(db, queue).listen(config.API_PORT, () => {
  console.log(
    `[api] listening on http://localhost:${config.API_PORT} ` +
      `(db: ${config.DATABASE_URL ? "postgres" : "embedded PGlite"}, ai: ${config.AI_PROVIDER}/${config.CHAT_MODEL})`,
  );
});

const shutdown = async () => {
  server.close();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
