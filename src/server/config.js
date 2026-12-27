import { resolve } from "node:path";
import { AppError } from "../domain/model.js";

export const DEMO_OWNER = {
  id: "117fe37e-a3ae-48e0-9bbc-d5cf7ba840cc",
  name: "Maya Rao",
  email: "owner@zipyza.test",
  phone: "",
  owner: true,
};
export const DEMO_STAFF = {
  id: "57afd8d9-5f44-40f0-bf60-184eea73ee3d",
  name: "Arjun Patel",
  email: "staff@zipyza.test",
  loginId: "demo-staff",
};

export function settings() {
  const mode =
    process.env.ZIPYZA_MODE ||
    (process.env.NODE_ENV === "production" || process.env.DATABASE_URL
      ? "live"
      : "demo");
  if (!["demo", "live"].includes(mode))
    throw new AppError("Set ZIPYZA_MODE to demo or live", 503);
  const origin = process.env.ZIPYZA_APP_ORIGIN || "";
  if (origin) {
    let configuredOrigin;
    try {
      configuredOrigin = new URL(origin);
    } catch {
      throw new AppError("Set ZIPYZA_APP_ORIGIN to the app's URL", 503);
    }
    if (
      configuredOrigin.origin !== origin ||
      (mode === "live" && configuredOrigin.protocol !== "https:")
    ) {
      throw new AppError(
        "Use the app origin without a path and use HTTPS in live mode",
        503,
      );
    }
  }
  if (mode === "demo") {
    return {
      mode,
      origin,
      path: resolve(
        /* turbopackIgnore: true */ process.env.ZIPYZA_DEMO_DB_PATH ||
          ".zipyza/demo-db",
      ),
      ownerId: DEMO_OWNER.id,
    };
  }
  const databaseUrl = process.env.DATABASE_URL;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_ANON_KEY;
  const ownerId = process.env.OWNER_USER_ID;
  if (
    !databaseUrl ||
    !supabaseUrl ||
    !supabaseKey ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ownerId || "")
  ) {
    throw new AppError(
      "Set DATABASE_URL, SUPABASE_URL, SUPABASE_ANON_KEY, and OWNER_USER_ID for live mode",
      503,
    );
  }
  return {
    mode,
    origin,
    databaseUrl,
    supabaseUrl,
    supabaseKey,
    ownerId: ownerId.toLowerCase(),
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  };
}

export function checkOrigin(request, config) {
  const requestUrl = new URL(request.url);
  const host = request.headers.get("host");
  const address =
    host && /^[a-z0-9.:[\]-]+$/i.test(host)
      ? new URL(requestUrl.protocol + "//" + host)
      : requestUrl;
  if (
    config.mode === "demo" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(address.hostname)
  ) {
    throw new AppError("Demo mode is available on this computer only", 403);
  }
  if (["GET", "HEAD"].includes(request.method)) return;
  const target = config.origin || address.origin;
  const source = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (
    (source && source !== target) ||
    (!source && ["cross-site", "same-site"].includes(fetchSite))
  ) {
    throw new AppError("Use the workspace from its configured address", 403);
  }
}
