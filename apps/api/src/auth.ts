import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { config } from "./config.js";
import type { Db } from "./db/index.js";
import { removeUserDir } from "./ingest/storage.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: { id: string; email: string };
    }
  }
}

export const COOKIE = "docchat_sid";
const DUMMY_HASH = bcrypt.hashSync("timing-equaliser", 12);
const hashToken = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

export function userId(req: Request) {
  if (!req.user) throw new Error("requireAuth missing");
  return req.user.id;
}

export function requireAuth(db: Db) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = req.cookies?.[COOKIE];
    if (typeof token === "string" && token) {
      const { rows } = await db.query(
        `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [hashToken(token)],
      );
      if (rows[0]) {
        req.user = { id: rows[0].id, email: rows[0].email };
        return next();
      }
    }
    res.status(401).json({ error: "Not signed in" });
  };
}

async function startSession(db: Db, res: Response, uid: string) {
  const token = crypto.randomBytes(32).toString("base64url");
  const maxAge = config.SESSION_DAYS * 24 * 3600 * 1000;
  await db.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`, [
    hashToken(token),
    uid,
    new Date(Date.now() + maxAge),
  ]);
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.NODE_ENV === "production",
    maxAge,
    path: "/",
  });
}

export function authRouter(db: Db) {
  const r = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.NODE_ENV === "test" ? 1000 : 30,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "Too many attempts. Try again in a few minutes." },
  });

  r.post("/signup", limiter, async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message });
    const { email, password } = parsed.data;
    const hash = await bcrypt.hash(password, 12);
    const { rows } = await db.query(
      `INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id, email`,
      [email, hash],
    );
    if (!rows[0]) return void res.status(409).json({ error: "An account with this email already exists." });
    await startSession(db, res, rows[0].id);
    res.status(201).json({ user: rows[0] });
  });

  r.post("/login", limiter, async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    const fail = () => res.status(401).json({ error: "Invalid email or password." });
    if (!parsed.success) return void fail();
    const { rows } = await db.query(`SELECT id, email, password_hash FROM users WHERE email = $1`, [parsed.data.email]);
    const user = rows[0];
    // Compare against a dummy hash when the user doesn't exist to keep timing similar.
    const ok = await bcrypt.compare(parsed.data.password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) return void fail();
    await startSession(db, res, user.id);
    res.json({ user: { id: user.id, email: user.email } });
  });

  r.post("/logout", async (req, res) => {
    const token = req.cookies?.[COOKIE];
    if (token) await db.query(`DELETE FROM sessions WHERE token_hash = $1`, [hashToken(token)]);
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
  });

  r.get("/me", requireAuth(db), (req, res) => {
    res.json({ user: req.user });
  });

  // Deleting the account removes every row (FK cascades) and every stored file.
  r.delete("/account", requireAuth(db), async (req, res) => {
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const { rows } = await db.query(`SELECT password_hash FROM users WHERE id = $1`, [userId(req)]);
    if (!rows[0] || !(await bcrypt.compare(password, rows[0].password_hash))) {
      return void res.status(401).json({ error: "Password is incorrect." });
    }
    await db.query(`DELETE FROM users WHERE id = $1`, [userId(req)]);
    await removeUserDir(userId(req));
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
  });

  return r;
}
