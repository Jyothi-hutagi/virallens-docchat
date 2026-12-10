import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import multer from "multer";
import { authRouter, requireAuth } from "./auth.js";
import { config } from "./config.js";
import type { Db } from "./db/index.js";
import type { IngestQueue } from "./ingest/pipeline.js";
import { conversationsRouter } from "./routes/conversations.js";
import { documentsRouter } from "./routes/documents.js";

export function createApp(db: Db, queue: IngestQueue) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "same-origin" } }));
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // The web app proxies /api/* here, so requests are same-origin. Reject cross-site writes anyway.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (req.method !== "GET" && origin && origin !== config.WEB_ORIGIN && config.NODE_ENV !== "test") {
      return void res.status(403).json({ error: "Cross-origin request blocked." });
    }
    next();
  });

  app.get("/api/health", (_req, res) => void res.json({ ok: true }));
  app.use("/api/auth", authRouter(db));
  app.use("/api/documents", requireAuth(db), documentsRouter(db, queue));
  app.use("/api/conversations", requireAuth(db), conversationsRouter(db));

  app.use((_req, res) => void res.status(404).json({ error: "Not found" }));
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      const tooBig = err.code === "LIMIT_FILE_SIZE";
      const reply = () =>
        res.status(tooBig ? 413 : 400).json({ error: tooBig ? `File is larger than ${config.MAX_UPLOAD_MB} MB.` : err.message });
      // Drain the rest of the body first: closing mid-upload makes the web proxy report a 500 instead of this error.
      if (req.readableEnded) return void reply();
      req.on("end", reply).on("error", () => res.destroy());
      req.resume();
      return;
    }
    if (err?.type === "entity.parse.failed") return void res.status(400).json({ error: "Invalid JSON body." });
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  });
  return app;
}
