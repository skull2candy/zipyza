export const SECTIONS = [
  "Businesses",
  "Properties",
  "Customers",
  "Packages",
  "Subscriptions",
  "Vendors",
  "Expenses",
  "Restaurant Menu",
  "Daily Sales",
  "Invoices",
  "Payments",
  "Pending Entries",
  "Change Requests",
  "History",
  "Settings",
  "Master Categories",
  "Menu Categories",
  "Restaurant Orders",
  "Restaurant Tables",
  "Food Menu",
  "Fitness",
  "Staff & Roles",
  "Email History",
];

export const METADATA = [
  "customerSequence",
  "invoiceSequence",
  "invoiceLayouts",
  "ownerProfile",
];
export const TIME_ZONE = "Asia/Kolkata";

export class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function requireValue(condition, message, status = 400) {
  if (!condition) throw new AppError(message, status);
}

export function normalizeWorkspace(value = {}) {
  const result = {};
  for (const section of SECTIONS) {
    result[section] = Array.isArray(value?.[section]) ? value[section] : [];
  }
  for (const key of METADATA) {
    if (value?.[key] !== undefined) result[key] = value[key];
  }
  return result;
}

export function isObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function businessDate(date = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TIME_ZONE }).format(date);
}

export function validDate(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

export function shiftDate(date, days) {
  return new Date(Date.parse(date) + days * 86400000)
    .toISOString()
    .slice(0, 10);
}

export function monthEnd(date) {
  const [year, month] = date.split("-").map(Number);
  const stop = new Date(date);
  stop.setUTCFullYear(year, month, 0);
  return stop.toISOString().slice(0, 10);
}

export function text(value, max = 500) {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}

export function cents(value) {
  return Math.round(Number(value) * 100);
}

export function amount(
  value,
  message = "Enter a valid amount",
  allowZero = false,
) {
  const rounded = cents(value);
  requireValue(
    value !== "" &&
      value !== null &&
      Number.isSafeInteger(rounded) &&
      (allowZero ? rounded >= 0 : rounded > 0),
    message,
  );
  return rounded / 100;
}

export const PAYMENT_MODES = ["Cash", "UPI", "Bank Transfer", "Other"];

export function money(value) {
  const number = Number(value) || 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  }).format(number);
}

export function isActive(record) {
  return !!record && record.status !== "Deactivated" && !record.zArchived;
}

export function workspacePatch(before, after) {
  const records = {};
  const meta = {};
  for (const section of SECTIONS) {
    const previous = new Map(
      (before[section] || []).map((row) => [row.id, row]),
    );
    const next = after[section] || [];
    const upsert = next.filter(
      (row) => JSON.stringify(previous.get(row.id)) !== JSON.stringify(row),
    );
    const ids = new Set(next.map((row) => row.id));
    const remove = [...previous.keys()].filter((id) => !ids.has(id));
    if (upsert.length || remove.length) records[section] = { upsert, remove };
  }
  for (const key of METADATA) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key]))
      meta[key] = after[key] ?? null;
  }
  return { records, meta };
}

export function invoicePaid(workspace, invoiceId) {
  return (
    workspace.Payments.filter(
      (payment) => payment.invoice === invoiceId,
    ).reduce((sum, payment) => sum + cents(payment.amount), 0) / 100
  );
}

export function expensePaid(expense) {
  if (!Array.isArray(expense.vendorPayments)) {
    return expense.mode === "Credit" ? 0 : Number(expense.amount || 0);
  }
  return (
    expense.vendorPayments.reduce(
      (sum, payment) => sum + cents(payment.amount),
      0,
    ) / 100
  );
}

export function ledger(
  workspace,
  { customer = "", business = "", from = "", to = "" } = {},
) {
  const customers = new Map(workspace.Customers.map((row) => [row.id, row]));
  const invoices = new Map(workspace.Invoices.map((row) => [row.id, row]));
  const rows = [];
  for (const invoice of workspace.Invoices) {
    if (invoice.voided) continue;
    rows.push({
      id: invoice.id,
      date: invoice.date || invoice.start,
      type: "Invoice",
      customer: invoice.customer,
      business: invoice.business,
      reference: invoice.number || invoice.id,
      debit: Number(invoice.amount),
      credit: 0,
      note: invoice.package || "",
    });
  }
  for (const payment of workspace.Payments) {
    const invoice = invoices.get(payment.invoice);
    rows.push({
      id: payment.id,
      date: payment.date,
      type: payment.advance
        ? "Advance received"
        : payment.advanceSource
          ? "Advance applied"
          : "Payment",
      customer: payment.customer || invoice?.customer,
      business: payment.business || invoice?.business,
      reference: payment.receiptId || payment.reference || payment.id,
      debit: 0,
      credit: Number(payment.amount),
      note: invoice?.number || payment.mode || "",
    });
  }
  const totals = new Map();
  return rows
    .filter(
      (row) =>
        (!customer || row.customer === customer) &&
        (!business || row.business === business),
    )
    .sort(
      (a, b) =>
        String(a.date).localeCompare(String(b.date)) ||
        b.debit - a.debit ||
        a.id.localeCompare(b.id),
    )
    .map((row) => {
      const key = String(row.customer) + "\0" + String(row.business);
      const balance =
        (totals.get(key) || 0) + cents(row.debit) - cents(row.credit);
      totals.set(key, balance);
      return {
        ...row,
        name: customers.get(row.customer)?.name || row.customer || "—",
        balance: balance / 100,
      };
    })
    .filter((row) => (!from || row.date >= from) && (!to || row.date <= to));
}
