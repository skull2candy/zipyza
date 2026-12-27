import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeWorkspace,
  ledger,
  workspacePatch,
} from "../src/domain/model.js";
import {
  allocateAdvance,
  invoiceCandidates,
  membershipBoundary,
  recordReceipt,
  settleSale,
} from "../src/domain/finance.js";
import { can } from "../src/domain/permissions.js";
import { applyBilling } from "../src/server/billing.js";

const uuid = () => String(++sequence);
let sequence = 0;

test("older snapshots normalize, billing backfills missing months, and repeats are idempotent", () => {
  const data = normalizeWorkspace({
    Subscriptions: [
      {
        id: "sub",
        customer: "tenant",
        business: "Harbor",
        package: "Stay",
        start: "2026-01-16",
        end: "2026-04-30",
        status: "Active",
        amount: 3100,
        billingMode: "Auto",
      },
    ],
  });
  assert.deepEqual(data["Change Requests"], []);
  const first = applyBilling(data, "2026-03-12");
  assert.equal(first.invoices, 3);
  assert.deepEqual(
    data.Invoices.map((invoice) => [
      invoice.start,
      invoice.end,
      invoice.amount,
    ]),
    [
      ["2026-01-16", "2026-01-31", 1600],
      ["2026-02-01", "2026-02-28", 3100],
      ["2026-03-01", "2026-03-31", 3100],
    ],
  );
  assert.equal(applyBilling(data, "2026-03-13").invoices, 0);
  assert.equal(new Set(data.Invoices.map((row) => row.number)).size, 3);
});

test("fixed-month memberships keep their original month-day anchor", () => {
  assert.equal(
    membershipBoundary("2024-01-31", "Package Months", 1, 1),
    "2024-02-29",
  );
  assert.equal(
    membershipBoundary("2024-01-31", "Package Months", 1, 2),
    "2024-03-31",
  );
  const data = normalizeWorkspace({
    Subscriptions: [
      {
        id: "sub",
        customer: "tenant",
        business: "Harbor",
        amount: 200,
        start: "2024-01-31",
        end: "2024-03-30",
        status: "Active",
        cycleType: "Package Months",
        cycleLength: 1,
      },
    ],
  });
  assert.deepEqual(
    invoiceCandidates(data, { to: "2024-03-10", day: "2024-03-10" }).map(
      ({ start, end }) => [start, end],
    ),
    [
      ["2024-01-31", "2024-02-28"],
      ["2024-02-29", "2024-03-30"],
    ],
  );
});

test("a scheduled transfer preserves billed and paid totals and finalizes a due deactivation", () => {
  const source = {
    id: "from",
    customer: "tenant",
    business: "Harbor",
    package: "Stay",
    start: "2026-01-01",
    end: "2026-01-20",
    amount: 600,
    status: "Active",
    billingMode: "Manual",
  };
  const data = normalizeWorkspace({
    Businesses: [{ name: "Harbor" }, { name: "Onyx" }],
    Packages: [{ name: "Long stay", business: "Onyx" }],
    Subscriptions: [
      source,
      {
        ...source,
        id: "closing",
        customer: "another",
        end: "2026-01-02",
        deactivationDate: "2026-01-02",
      },
    ],
    Invoices: [
      {
        id: "invoice",
        subscription: "from",
        customer: "tenant",
        business: "Harbor",
        start: "2026-01-01",
        end: "2026-01-06",
        amount: 600,
      },
    ],
    Payments: [
      {
        id: "receipt",
        invoice: "invoice",
        customer: "tenant",
        business: "Harbor",
        amount: 300,
      },
    ],
    "Change Requests": [
      {
        id: "transfer",
        type: "Subscription Edit",
        record: "from",
        status: "Scheduled",
        scheduledTransfer: {
          source: structuredClone(source),
          next: {
            ...source,
            id: undefined,
            start: "2026-01-03",
            business: "Onyx",
            package: "Long stay",
          },
        },
      },
      {
        id: "close",
        type: "Subscription",
        record: "closing",
        status: "Scheduled",
        date: "2026-01-02",
      },
    ],
  });
  const run = applyBilling(data, "2026-01-03");
  assert.deepEqual([run.transfers, run.deactivations, run.blocked], [1, 1, 0]);
  assert.deepEqual(
    data.Invoices.map((row) => row.amount),
    [200, 400],
  );
  assert.deepEqual(
    data.Payments.map((row) => row.amount),
    [100, 200],
  );
  assert.equal(
    data.Subscriptions.find((row) => row.id === "closing").status,
    "Deactivated",
  );
});

test("overpayments become an advance and the ledger preserves receipt and balance totals", () => {
  const data = normalizeWorkspace({
    Customers: [{ id: "tenant", name: "Sample Tenant" }],
    Invoices: [
      {
        id: "old",
        number: "INV-1",
        customer: "tenant",
        business: "Harbor",
        start: "2026-01-01",
        end: "2026-01-31",
        amount: 100,
      },
    ],
  });
  recordReceipt(
    data,
    data.Invoices[0],
    { amount: 140, date: "2026-01-20", mode: "Cash" },
    "Owner",
    uuid,
    "2026-01-21",
  );
  const next = {
    id: "new",
    number: "INV-2",
    customer: "tenant",
    business: "Harbor",
    start: "2026-02-01",
    end: "2026-02-28",
    amount: 50,
  };
  data.Invoices.push(next);
  allocateAdvance(data, next, "2026-02-01", uuid);
  assert.deepEqual(
    data.Payments.map((row) => row.amount),
    [100, 40],
  );
  const rows = ledger(data, { customer: "tenant" });
  assert.equal(rows.at(-1).balance, 10);
  assert.equal(
    rows.reduce((total, row) => total + row.credit, 0),
    140,
  );
});

test("staff permissions are assigned by business and individual action", () => {
  const plan = {
    Harbor: { "POS Daily Sales": "add", "Pending Action": "view" },
  };
  assert.equal(can(plan, "Harbor", "POS Daily Sales", "add"), true);
  assert.equal(can(plan, "Harbor", "POS Daily Sales", "edit"), false);
  assert.equal(can(plan, "Kitchen", "POS Daily Sales", "view"), false);
  assert.equal(can(plan, "Harbor", "Pending Action", "edit"), false);
});

test("a POS settlement records its own collection date once", () => {
  const sale = { date: "2026-01-05", status: "Pending", amount: 250 };
  settleSale(
    sale,
    { date: "2026-01-07", mode: "UPI", reference: "TEST" },
    "2026-01-09",
  );
  assert.deepEqual(
    [sale.date, sale.paidDate, sale.status, sale.mode],
    ["2026-01-05", "2026-01-07", "Paid", "UPI"],
  );
  assert.throws(
    () => settleSale(sale, { date: "2026-01-08", mode: "Cash" }, "2026-01-09"),
    /pending sales/,
  );
});

test("a record patch sends changed records without unchanged workspace sections", () => {
  const before = normalizeWorkspace({
    Businesses: [{ id: "one", name: "Harbor" }],
    Customers: [{ id: "old", name: "Previous" }],
    invoiceSequence: 1,
  });
  const after = structuredClone(before);
  after.Customers = [{ id: "new", name: "New tenant" }];
  after.invoiceSequence = 2;
  assert.deepEqual(workspacePatch(before, after), {
    records: { Customers: { upsert: after.Customers, remove: ["old"] } },
    meta: { invoiceSequence: 2 },
  });
});
