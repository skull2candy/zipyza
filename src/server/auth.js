import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { AppError, requireValue, text } from "../domain/model.js";
import { DEMO_OWNER, DEMO_STAFF, settings } from "./config.js";
import { writeAudit } from "./audit.js";

const scryptAsync = promisify(scrypt);
const SESSION_COOKIE = "zipyza_session";
const SESSION_DURATION = 8 * 60 * 60;
const digest = (token) => createHash("sha256").update(token).digest("hex");
const attemptKey = Symbol.for("zipyza.login-attempts");
const attempts = (globalThis[attemptKey] ??= new Map());

function sessionCookie(token, maxAge, config) {
  const secure = config.mode === "live" ? "; Secure" : "";
  return (
    SESSION_COOKIE +
    "=" +
    token +
    "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
    maxAge +
    secure
  );
}

function readToken(request) {
  const cookie = request.headers.get("cookie") || "";
  return (
    cookie.match(/(?:^|;\s*)zipyza_session=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1] ||
    ""
  );
}

export function supabase(config = settings(), service = false) {
  if (service && !config.serviceKey)
    throw new AppError(
      "Set SUPABASE_SERVICE_ROLE_KEY to provision live staff accounts",
      503,
    );
  return createClient(
    config.supabaseUrl,
    service ? config.serviceKey : config.supabaseKey,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );
}

export async function passwordHash(password) {
  const salt = randomBytes(16).toString("hex");
  const key = await scryptAsync(password, salt, 64);
  return salt + "." + key.toString("hex");
}

async function verifyPassword(password, hash) {
  if (!hash) return false;
  const [salt, hex] = hash.split(".");
  const key = await scryptAsync(password, salt, 64);
  const reference = Buffer.from(hex, "hex");
  return key.length === reference.length && timingSafeEqual(key, reference);
}

export function checkPassword(password) {
  requireValue(
    typeof password === "string" &&
      password.length >= 12 &&
      password.length <= 128,
    "Use 12–128 characters for the password",
  );
}

function checkRate(login) {
  const now = Date.now();
  for (const [key, value] of attempts)
    if (value.until <= now) attempts.delete(key);
  const current = attempts.get(login) || { count: 0, until: now + 60000 };
  if (current.count >= 8 || attempts.size >= 4096)
    throw new AppError(
      "Too many sign-in attempts. Try again in a minute.",
      429,
    );
  current.count++;
  attempts.set(login, current);
}

function staffIdentity(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    owner: false,
    plan: row.plan || {},
  };
}

async function createSession(db, identity, config) {
  const token = randomBytes(32).toString("base64url");
  await db.transaction(async (connection) => {
    await connection.query(
      "DELETE FROM zipyza_app.sessions WHERE expires_at <= now()",
    );
    await connection.query(
      "INSERT INTO zipyza_app.sessions(digest,user_id,profile,expires_at) VALUES($1,$2,$3,now() + ($4::integer * interval '1 second'))",
      [digest(token), identity.id, JSON.stringify(identity), SESSION_DURATION],
    );
  });
  return { identity, cookie: sessionCookie(token, SESSION_DURATION, config) };
}

export async function signIn(db, config, body) {
  if (config.mode === "demo" && body.demoRole === "owner")
    return createSession(db, DEMO_OWNER, config);
  if (config.mode === "demo" && body.demoRole === "staff") {
    const { rows } = await db.query(
      "SELECT * FROM zipyza_app.staff WHERE id=$1 AND active",
      [DEMO_STAFF.id],
    );
    requireValue(rows[0], "The demo staff account is disabled", 403);
    return createSession(db, staffIdentity(rows[0]), config);
  }
  const login =
    typeof body.login === "string" ? body.login.trim().toLowerCase() : "";
  const password = body.password;
  requireValue(
    login.length > 0 &&
      login.length <= 254 &&
      typeof password === "string" &&
      password.length > 0 &&
      password.length <= 1024,
    "Enter your login and password",
    401,
  );
  checkRate(login);
  const { rows } = await db.query(
    "SELECT * FROM zipyza_app.staff WHERE lower(login_id)=$1 OR lower(email)=$1 ORDER BY (lower(email)=$1) DESC LIMIT 1",
    [login],
  );
  const staff = rows[0];
  const reject = () => {
    throw new AppError("Check your login and password", 401);
  };
  if (staff && !staff.active) reject();
  if (config.mode === "demo") {
    if (!staff || !(await verifyPassword(password, staff.password_hash)))
      reject();
    attempts.delete(login);
    return createSession(db, staffIdentity(staff), config);
  }
  if (!staff && !login.includes("@")) reject();
  const { data, error } = await supabase(config).auth.signInWithPassword({
    email: staff?.email || login,
    password,
  });
  if (error || !data?.user) reject();
  const user = data.user;
  if (user.id !== config.ownerId && (!staff || staff.id !== user.id)) reject();
  attempts.delete(login);
  const owner = {
    id: user.id,
    name: text(
      user.user_metadata?.full_name || user.user_metadata?.name || "Owner",
    ),
    email: user.email || "",
    phone: user.phone || "",
    owner: true,
  };
  return createSession(
    db,
    user.id === config.ownerId ? owner : staffIdentity(staff),
    config,
  );
}

export async function currentSession(db, config, request) {
  const token = readToken(request);
  if (!token) return null;
  const key = digest(token);
  const { rows } = await db.query(
    "SELECT s.user_id,s.profile,s.expires_at,t.name,t.email,t.phone,t.plan,t.active FROM zipyza_app.sessions s LEFT JOIN zipyza_app.staff t ON t.id=s.user_id WHERE s.digest=$1 AND s.expires_at>now()",
    [key],
  );
  const row = rows[0];
  if (!row || (row.user_id !== config.ownerId && !row.active)) return null;
  const identity =
    row.user_id === config.ownerId
      ? { ...row.profile, id: row.user_id, owner: true }
      : staffIdentity({ ...row, id: row.user_id });
  return { identity, digest: key, expiresAt: row.expires_at };
}

export async function signOut(db, config, request) {
  const token = readToken(request);
  if (token)
    await db.query("DELETE FROM zipyza_app.sessions WHERE digest=$1", [
      digest(token),
    ]);
  return sessionCookie("", 0, config);
}

export async function changePassword(db, config, session, values) {
  const { identity } = session;
  const current = typeof values.current === "string" ? values.current : "";
  const next = values.password;
  requireValue(
    current.length && current.length <= 1024,
    "Enter your current password",
  );
  checkPassword(next);
  if (config.mode === "live") {
    const client = supabase(config);
    const { data, error } = await client.auth.signInWithPassword({
      email: identity.email,
      password: current,
    });
    requireValue(
      !error && data.user?.id === identity.id,
      "Check your current password",
      401,
    );
    const updated = await client.auth.updateUser({ password: next });
    requireValue(
      !updated.error,
      "The authentication provider rejected the new password",
    );
  } else {
    requireValue(
      identity.id !== DEMO_OWNER.id && identity.id !== DEMO_STAFF.id,
      "The sample accounts use local demo access",
    );
    const { rows } = await db.query(
      "SELECT password_hash FROM zipyza_app.staff WHERE id=$1 AND active",
      [identity.id],
    );
    requireValue(
      await verifyPassword(current, rows[0]?.password_hash),
      "Check your current password",
      401,
    );
    await db.query("UPDATE zipyza_app.staff SET password_hash=$2 WHERE id=$1", [
      identity.id,
      await passwordHash(next),
    ]);
  }
  await db.transaction(async (connection) => {
    await connection.query(
      "DELETE FROM zipyza_app.sessions WHERE user_id=$1 AND digest<>$2",
      [identity.id, session.digest],
    );
    await writeAudit(
      connection,
      identity,
      "Account",
      identity.id,
      "Password changed",
      null,
      null,
    );
  });
}

export async function endOtherSessions(db, session) {
  const { rows } = await db.query(
    "DELETE FROM zipyza_app.sessions WHERE user_id=$1 AND digest<>$2 RETURNING digest",
    [session.identity.id, session.digest],
  );
  return rows.length;
}
