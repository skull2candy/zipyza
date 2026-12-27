import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { handleRequest } from "../src/server/api.js";
import { database } from "../src/server/db.js";
import { businessDate, workspacePatch } from "../src/domain/model.js";

const directory = await mkdtemp(join(tmpdir(), "zipyza-api-test-"));
process.env.ZIPYZA_MODE = "demo";
process.env.ZIPYZA_DEMO_DB_PATH = join(directory, "db");
delete process.env.ZIPYZA_APP_ORIGIN;
after(async () => {
  await (await database()).close();
  await rm(directory, { recursive: true, force: true });
});

async function request(
  path,
  { method = "GET", body, cookie, status = 200 } = {},
) {
  const url = new URL(path, "http://127.0.0.1");
  const response = await handleRequest(
    new Request(url, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
    url.pathname.split("/").slice(2),
  );
  const content = response.headers.get("content-type")?.includes("json")
    ? await response.json()
    : null;
  assert.equal(response.status, status, content?.message || path);
  return {
    content,
    cookie: response.headers.get("set-cookie")?.split(";")[0],
    response,
  };
}

test("native API provisions staff, scopes normal views and records correctly attributed changes", async () => {
  assert.deepEqual((await request("/api/health")).content, { status: "ok" });
  const owner = (
    await request("/api/session", {
      method: "POST",
      body: { demoRole: "owner" },
    })
  ).cookie;
  const plan = {
    "Harbor House": {
      "New Entry": "add",
      "Pending Action": "view",
      Tenants: "view",
    },
  };
  const created = (
    await request("/api/staff", {
      method: "POST",
      cookie: owner,
      body: {
        name: "Sample Clerk",
        loginId: "sample-clerk",
        email: "clerk@example.test",
        password: "sample-password-26",
        plan,
      },
    })
  ).content;
  const staff = (
    await request("/api/session", {
      method: "POST",
      body: { login: "sample-clerk", password: "sample-password-26" },
    })
  ).cookie;
  await request("/api/workspace", { cookie: staff, status: 403 });
  const view = (
    await request("/api/staff/view?module=Pending%20Action", { cookie: staff })
  ).content;
  assert.deepEqual(Object.keys(view).sort(), ["packages", "rows"]);
  const entry = (
    await request("/api/staff/action", {
      method: "POST",
      cookie: staff,
      body: {
        business: "Harbor House",
        module: "New Entry",
        values: {
          name: "Test Tenant",
          type: "Tenant",
          customerType: "Tenant",
          phone: "0000000987",
          room: "903",
        },
      },
    })
  ).content;
  const events = (
    await request("/api/audit", { cookie: owner })
  ).content.filter((row) => row.record_id === entry.id);
  assert.deepEqual(
    events.map((row) => row.actor),
    ["Sample Clerk"],
  );
  await request("/api/staff", {
    method: "PUT",
    cookie: owner,
    body: { id: created.id, active: false },
  });
  await request("/api/staff/view", { cookie: staff, status: 401 });
});

test("owner record changes, private attachments, version conflicts, and pending POS settlement", async () => {
  const owner = (
    await request("/api/session", {
      method: "POST",
      body: { demoRole: "owner" },
    })
  ).cookie;
  const staff = (
    await request("/api/session", {
      method: "POST",
      body: { demoRole: "staff" },
    })
  ).cookie;
  const previous = (await request("/api/workspace", { cookie: owner })).content;
  const attachment = await readFile(
    new URL("../public/zipyza-symbol.webp", import.meta.url),
  );
  const next = structuredClone(previous.data);
  const id = randomUUID();
  next.Expenses.push({
    id,
    name: "Test image",
    business: "Harbor House",
    date: businessDate(),
    amount: 25,
    mode: "Credit",
    proof: "data:image/webp;base64," + attachment.toString("base64"),
  });
  const patch = {
    version: previous.version,
    patch: workspacePatch(previous.data, next),
  };
  const saved = (
    await request("/api/workspace", {
      method: "PUT",
      cookie: owner,
      body: patch,
    })
  ).content;
  await request("/api/workspace", {
    method: "PUT",
    cookie: owner,
    body: patch,
    status: 409,
  });
  const proof = saved.data.Expenses.find((row) => row.id === id).proof;
  assert.match(proof, /^\/api\/evidence\//);
  const image = (await request(proof, { cookie: owner })).response;
  assert.equal(image.headers.get("content-type"), "image/webp");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), attachment);
  await request(proof, { cookie: staff, status: 403 });
  const sale = (
    await request("/api/pos/sales", {
      method: "POST",
      cookie: staff,
      body: {
        id: "sale-demo-3",
        business: "Tamarind Kitchen",
        values: { date: businessDate(), mode: "UPI" },
      },
    })
  ).content;
  assert.equal(sale.status, "Paid");
  assert.equal(sale.paidDate, businessDate());
});
