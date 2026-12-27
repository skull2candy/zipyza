import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  AppError,
  businessDate,
  isObject,
  requireValue,
  text,
  validDate,
} from "../domain/model.js";
import {
  createInvoices,
  invoiceCandidates,
  settleExpense,
} from "../domain/finance.js";
import { auditHistory } from "./audit.js";
import {
  currentSession,
  signIn,
  signOut,
  changePassword,
  endOtherSessions,
} from "./auth.js";
import { runBilling, startBillingWorker } from "./billing.js";
import { checkOrigin, settings } from "./config.js";
import { database } from "./db.js";
import { imageById } from "./attachments.js";
import {
  createStaff,
  editStaff,
  savePosSale,
  staffList,
  staffView,
  submitStaffAction,
  submitStaffRequest,
} from "./staff.js";
import {
  exportWorkspace,
  importWorkspace,
  persistWorkspace,
  readWorkspace,
  updateWorkspace,
} from "./workspace.js";

const bytes = 1024 * 1024;
const cache = { "Cache-Control": "private, no-store" };

function json(value, status = 200, headers = {}) {
  return Response.json(value, { status, headers: { ...cache, ...headers } });
}

async function readJson(request, limit = 3 * bytes) {
  requireValue(
    request.headers.get("content-type")?.split(";")[0] === "application/json",
    "Send a JSON request",
    415,
  );
  requireValue(
    Number(request.headers.get("content-length") || 0) <= limit,
    "This submission is too large",
    413,
  );
  const reader = request.body?.getReader();
  requireValue(reader, "A request body is required");
  const parts = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new AppError("This submission is too large", 413);
    }
    parts.push(Buffer.from(value));
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString("utf8"));
    requireValue(isObject(value), "Send a JSON object");
    return value;
  } catch {
    throw new AppError("Invalid JSON data");
  }
}

function validSchedule(request, config) {
  const secret = Buffer.from(process.env.ZIPYZA_BILLING_SECRET || "");
  const token = Buffer.from(
    request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1] || "",
  );
  return (
    config.mode === "live" &&
    secret.length >= 32 &&
    secret.length === token.length &&
    timingSafeEqual(secret, token)
  );
}

async function changeWorkspace(db, actor, callback) {
  return db.transaction(async (connection) => {
    const state = await readWorkspace(connection, true);
    const data = structuredClone(state.data);
    const result = callback(data);
    await persistWorkspace(connection, state, data, actor);
    return result;
  });
}

async function manualBilling(db, actor, values) {
  const { from, to, business = "" } = values;
  requireValue(
    validDate(from) &&
      validDate(to) &&
      from <= to &&
      Date.parse(to) - Date.parse(from) <= 366 * 86400000,
    "Choose a billing range of up to one year",
  );
  return changeWorkspace(db, actor, (data) => {
    requireValue(
      !business || data.Businesses.some((row) => row.name === business),
      "Unknown business",
    );
    const day = businessDate();
    const invoices = createInvoices(
      data,
      invoiceCandidates(data, { from, to, day, mode: "Manual", business }),
      day,
      randomUUID,
      "Manual",
    );
    return { count: invoices.length };
  });
}

const ownerRoutes = {
  "GET workspace": ({ db }) => readWorkspace(db),
  "PUT workspace": async ({ db, actor, body }) =>
    updateWorkspace(db, actor, await body()),
  "GET owner-profile": async ({ db, actor }) => {
    const { data } = await readWorkspace(db);
    return {
      name: actor.name,
      phone: actor.phone,
      ...(data.ownerProfile || {}),
      email: actor.email,
    };
  },
  "POST owner-profile": async ({ db, actor, body }) => {
    const values = await body();
    const name = text(values.name, 100);
    const phone = text(values.phone, 20);
    requireValue(
      name && (!phone || /^\+?[0-9]{10,15}$/.test(phone)),
      "Enter a name and a valid phone number",
    );
    return changeWorkspace(db, actor, (data) => {
      data.ownerProfile = { name, phone };
      return { ok: true };
    });
  },
  "GET staff": ({ db }) => staffList(db),
  "POST staff": async ({ db, config, actor, body }) =>
    createStaff(db, config, actor, await body()),
  "PUT staff": async ({ db, config, actor, body }) =>
    editStaff(db, config, actor, await body()),
  "GET audit": ({ db }) => auditHistory(db),
  "GET billing": async ({ db }) => ({
    billedAt: (await readWorkspace(db)).billedAt,
  }),
  "POST billing": ({ db }) => runBilling(db, { force: true }),
  "POST billing/manual": async ({ db, actor, body }) =>
    manualBilling(db, actor, await body()),
  "POST expenses/payment": async ({ db, actor, body }) => {
    const values = await body();
    return changeWorkspace(db, actor, (data) => {
      const expense = data.Expenses.find((row) => row.id === values.id);
      requireValue(expense, "Expense unavailable", 404);
      settleExpense(expense, values);
      return expense;
    });
  },
  "GET backup": ({ db }) => exportWorkspace(db),
  "POST backup": async ({ db, actor, body }) => {
    const restored = await importWorkspace(db, actor, await body(32 * bytes));
    return { version: restored.version, ok: true };
  },
};

const staffRoutes = {
  "GET staff/view": ({ db, actor, params }) => staffView(db, actor, params),
  "POST staff/action": async ({ db, actor, body }) =>
    submitStaffAction(db, actor, await body()),
  "POST staff/request": async ({ db, actor, body }) =>
    submitStaffRequest(db, actor, await body()),
};

const commonRoutes = {
  "POST pos/sales": async ({ db, actor, body }) =>
    savePosSale(db, actor, await body()),
  "GET account": async ({ session, config }) => ({
    expiresAt: session.expiresAt,
    mode: config.mode,
  }),
  "POST account/password": async ({ db, config, session, body }) => {
    await changePassword(db, config, session, await body());
    return { ok: true };
  },
  "DELETE account/sessions": async ({ db, session }) => ({
    ended: await endOtherSessions(db, session),
  }),
};

export async function handleRequest(request, path) {
  const route = path.join("/");
  const key = request.method + " " + route;
  try {
    const config = settings();
    checkOrigin(request, config);
    const db = await database();
    if (key === "GET health") {
      await db.query("SELECT 1");
      return json({ status: "ok" });
    }
    if (key === "POST billing/scheduled") {
      requireValue(validSchedule(request, config), "Sign-in required", 401);
      return json(await runBilling(db));
    }
    const body = (limit) => readJson(request, limit);
    if (key === "POST session") {
      const { identity, cookie } = await signIn(db, config, await body(16384));
      startBillingWorker();
      return json({ identity }, 200, { "Set-Cookie": cookie });
    }
    if (key === "DELETE session")
      return json({ ok: true }, 200, {
        "Set-Cookie": await signOut(db, config, request),
      });
    const session = await currentSession(db, config, request);
    if (key === "GET session")
      return json({ mode: config.mode, identity: session?.identity || null });
    requireValue(session, "Sign in to access the workspace", 401);
    const actor = session.identity;
    if (
      request.method === "GET" &&
      path.length === 2 &&
      path[0] === "evidence"
    ) {
      requireValue(actor.owner, "Attachments are available to the owner", 403);
      const image = await imageById(db, path[1]);
      requireValue(image, "Attachment unavailable", 404);
      return new Response(Buffer.from(image.content, "base64"), {
        headers: {
          ...cache,
          "Content-Type": image.media_type,
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const context = {
      actor,
      db,
      config,
      session,
      body,
      params: new URL(request.url).searchParams,
    };
    const own = Object.hasOwn(ownerRoutes, key);
    const staff = Object.hasOwn(staffRoutes, key);
    if (own || staff)
      requireValue(
        actor.owner === own,
        "This action is unavailable to your role",
        403,
      );
    const handle = own
      ? ownerRoutes[key]
      : staff
        ? staffRoutes[key]
        : Object.hasOwn(commonRoutes, key)
          ? commonRoutes[key]
          : null;
    requireValue(handle, "Page unavailable", 404);
    startBillingWorker();
    return json(await handle(context));
  } catch (error) {
    if (error instanceof AppError)
      return json({ message: error.message }, error.status);
    console.error("Zipyza request", key, error);
    return json(
      { message: "The workspace service is unavailable. Try again shortly." },
      503,
    );
  }
}
