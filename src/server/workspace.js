import { randomUUID } from "node:crypto";
import {
  METADATA,
  SECTIONS,
  amount,
  businessDate,
  cents,
  expensePaid,
  isActive,
  isObject,
  normalizeWorkspace,
  requireValue,
  text,
  validDate,
  workspacePatch,
} from "../domain/model.js";
import { embedImages, storeImages } from "./attachments.js";

export async function readWorkspace(connection, lock = false) {
  const query =
    "SELECT data, version, billed_at FROM zipyza_app.workspace WHERE id=1";
  const {
    rows: [row],
  } = await connection.query(query + (lock ? " FOR UPDATE" : ""));
  return {
    data: normalizeWorkspace(row?.data),
    version: row?.version ?? 0,
    billedAt: row?.billed_at || null,
  };
}

const savingSections = new Set(SECTIONS);
const financial = new Set(["Invoices", "Payments", "Expenses", "Daily Sales"]);
const idValid = (id) =>
  typeof id === "string" && id.length > 0 && id.length <= 160;

function changedFields(before, record, fields) {
  return !before || fields.some((key) => before[key] !== record[key]);
}

function validateRecord(section, record, before, workspace) {
  const requiredBusiness = [
    "Packages",
    "Invoices",
    "Subscriptions",
    "Expenses",
    "Daily Sales",
    "Restaurant Menu",
  ];
  if (
    (requiredBusiness.includes(section) || record.business) &&
    changedFields(before, record, ["business"])
  ) {
    requireValue(
      workspace.Businesses.some((row) => row.name === record.business),
      "Business is missing for " + section,
    );
  }
  if (
    [
      "Businesses",
      "Properties",
      "Vendors",
      "Customers",
      "Packages",
      "Restaurant Menu",
    ].includes(section)
  ) {
    requireValue(text(record.name), "Enter a name for " + section);
  }
  if (
    section === "Customers" &&
    record.phone &&
    changedFields(before, record, ["phone"])
  ) {
    const phone = String(record.phone).replace(/\D/g, "").slice(-10);
    requireValue(
      phone.length === 10 &&
        !workspace.Customers.some(
          (other) =>
            other.id !== record.id &&
            String(other.phone || "")
              .replace(/\D/g, "")
              .slice(-10) === phone,
        ),
      "Enter a unique 10 digit mobile number",
    );
  }
  if (section === "Customers" && record.zArchived && !before?.zArchived) {
    requireValue(
      text(record.zArchiveReason) &&
        !workspace.Subscriptions.some(
          (sub) =>
            sub.customer === record.id &&
            isActive(sub) &&
            sub.end >= businessDate(),
        ),
      "Close active and scheduled subscriptions before archiving the tenant",
    );
  }
  if (section === "Businesses" && changedFields(before, record, ["name"])) {
    requireValue(
      !workspace.Businesses.some(
        (other) =>
          other.id !== record.id &&
          text(other.name).toLowerCase() === text(record.name).toLowerCase(),
      ),
      "That business name is already in use",
    );
  }
  if (["Subscriptions", "Invoices"].includes(section)) {
    requireValue(
      validDate(record.start) &&
        validDate(record.end) &&
        record.start <= record.end,
      "Enter a valid billing period",
    );
    requireValue(
      workspace.Customers.some((row) => row.id === record.customer),
      "Customer is missing for " + section,
    );
    if (section === "Invoices") {
      const subscription = workspace.Subscriptions.find(
        (row) => row.id === record.subscription,
      );
      if (record.subscription)
        requireValue(
          subscription &&
            subscription.customer === record.customer &&
            subscription.business === record.business,
          "Invoice does not match its subscription",
        );
      if (record.number)
        requireValue(
          !workspace.Invoices.some(
            (other) => other.id !== record.id && other.number === record.number,
          ),
          "Invoice number is already in use",
        );
    }
    amount(
      record.amount,
      "Invalid billing amount",
      section === "Invoices" && !!record.correctionRequest,
    );
  }
  if (section === "Payments") {
    amount(record.amount);
    requireValue(
      validDate(record.date) && record.date <= businessDate(),
      "Enter a valid payment date",
    );
    if (record.invoice) {
      const invoice = workspace.Invoices.find(
        (row) => row.id === record.invoice,
      );
      requireValue(
        invoice &&
          (!record.customer || record.customer === invoice.customer) &&
          (!record.business || record.business === invoice.business),
        "Payment does not match its invoice",
      );
    } else {
      requireValue(
        record.advance &&
          workspace.Customers.some((row) => row.id === record.customer),
        "An advance requires a customer",
      );
    }
  }
  if (section === "Expenses") {
    amount(record.amount);
    requireValue(
      validDate(record.date) && record.date <= businessDate(),
      "Enter a valid expense date",
    );
    requireValue(
      cents(expensePaid(record)) <= cents(record.amount),
      "Expense payments exceed the amount due",
    );
    if (
      record.vendor &&
      changedFields(before, record, ["vendor", "business"])
    ) {
      requireValue(
        workspace.Vendors.some(
          (vendor) =>
            vendor.id === record.vendor && vendor.business === record.business,
        ),
        "Vendor does not match the expense business",
      );
    }
  }
  if (section === "Daily Sales") {
    amount(record.amount, "Invalid sale total", true);
    requireValue(
      validDate(record.date) && record.date <= businessDate(),
      "Enter a valid sale date",
    );
    if (record.paidDate)
      requireValue(
        validDate(record.paidDate) &&
          record.paidDate >= record.date &&
          record.paidDate <= businessDate(),
        "Enter a valid POS collection date",
      );
  }
  if (["Pending Entries", "Change Requests"].includes(section)) {
    requireValue(
      text(record.type) && text(record.status),
      "Request type or status is missing",
    );
  }
}

function applyPatch(before, patch) {
  requireValue(
    isObject(patch?.records) && isObject(patch?.meta),
    "Invalid workspace changes",
  );
  const result = structuredClone(before);
  for (const [section, change] of Object.entries(patch.records)) {
    requireValue(
      savingSections.has(section) &&
        isObject(change) &&
        Array.isArray(change.upsert) &&
        Array.isArray(change.remove),
      "Unknown workspace section or change",
    );
    const rows = new Map(result[section].map((row) => [row.id, row]));
    for (const id of change.remove) {
      requireValue(idValid(id), "Invalid record ID");
      const row = rows.get(id);
      requireValue(
        !row ||
          !financial.has(section) ||
          (section === "Payments" && row.advance === true && !row.invoice),
        "Keep posted financial records in the workspace",
      );
      rows.delete(id);
    }
    const touched = new Set();
    for (const record of change.upsert) {
      requireValue(
        isObject(record) && idValid(record.id) && !touched.has(record.id),
        "Invalid or repeated record ID",
      );
      rows.set(record.id, record);
      touched.add(record.id);
    }
    result[section] = [...rows.values()];
  }
  for (const [name, value] of Object.entries(patch.meta)) {
    requireValue(METADATA.includes(name), "Unknown workspace setting");
    if (name.endsWith("Sequence"))
      requireValue(
        Number.isSafeInteger(value) && value >= 0,
        "Invalid record sequence",
      );
    else requireValue(isObject(value), "Invalid workspace settings");
    result[name] = value;
  }
  for (const [section, change] of Object.entries(patch.records)) {
    for (const record of change.upsert)
      validateRecord(
        section,
        record,
        before[section].find((row) => row.id === record.id),
        result,
      );
  }
  const checkedInvoices = new Set(
    (patch.records.Invoices?.upsert || []).map((row) => row.id),
  );
  for (const payment of patch.records.Payments?.upsert || [])
    if (payment.invoice) checkedInvoices.add(payment.invoice);
  for (const id of checkedInvoices) {
    const invoice = result.Invoices.find((row) => row.id === id);
    if (!invoice) continue;
    const paid = result.Payments.filter((row) => row.invoice === id).reduce(
      (sum, row) => sum + cents(row.amount),
      0,
    );
    requireValue(
      paid <= cents(invoice.amount),
      "Recorded payments exceed the invoice total",
    );
  }
  return result;
}

function auditChanges(before, after, actor, defaultAction) {
  const { records, meta } = workspacePatch(before, after);
  const changes = [];
  const actions = new Map(
    after.History.slice(before.History.length).map((row) => [
      row.record,
      row.action,
    ]),
  );
  for (const [section, update] of Object.entries(records)) {
    if (section === "History") continue;
    const previous = new Map(before[section].map((row) => [row.id, row]));
    for (const row of update.upsert) {
      const old = previous.get(row.id) ?? null;
      changes.push({
        section,
        record_id: row.id,
        action:
          actions.get(row.id) || defaultAction || (old ? "Updated" : "Created"),
        before_data: old,
        after_data: row,
      });
    }
    for (const id of update.remove) {
      changes.push({
        section,
        record_id: id,
        action: actions.get(id) || defaultAction || "Removed",
        before_data: previous.get(id),
        after_data: null,
      });
    }
  }
  for (const key of Object.keys(meta)) {
    changes.push({
      section: "Settings",
      record_id: key,
      action: "Updated settings",
      before_data: before[key],
      after_data: after[key],
    });
  }
  return {
    actor,
    changes,
    dirty: Object.keys(records).length > 0 || Object.keys(meta).length > 0,
  };
}

export async function persistWorkspace(
  connection,
  state,
  data,
  actor,
  { action, billed = false } = {},
) {
  const { changes, dirty } = auditChanges(state.data, data, actor, action);
  if (dirty) {
    await connection.query(
      "UPDATE zipyza_app.workspace SET data=$1,version=version+1 WHERE id=1",
      [JSON.stringify(data)],
    );
    if (changes.length) {
      await connection.query(
        "INSERT INTO zipyza_app.audit(actor_id,actor,section,record_id,action,before_data,after_data) SELECT $1,$2,section,record_id,action,before_data,after_data FROM jsonb_to_recordset($3::jsonb) AS r(section text,record_id text, action text,before_data jsonb,after_data jsonb)",
        [actor.id, actor.name, JSON.stringify(changes)],
      );
    }
  }
  if (billed)
    await connection.query(
      "UPDATE zipyza_app.workspace SET billed_at=now() WHERE id=1",
    );
  return {
    data,
    version: state.version + Number(dirty),
    billedAt: billed ? new Date() : state.billedAt,
  };
}

export async function updateWorkspace(db, actor, update) {
  return db.transaction(async (connection) => {
    const state = await readWorkspace(connection, true);
    requireValue(
      Number.isInteger(update?.version) && state.version === update.version,
      "The workspace changed. Reopen the current record before saving.",
      409,
    );
    await storeImages(connection, update.patch);
    const data = applyPatch(state.data, update.patch);
    return persistWorkspace(connection, state, data, actor);
  });
}

export async function exportWorkspace(db) {
  const { data } = await readWorkspace(db);
  return {
    format: "zipyza-workspace",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: await embedImages(db, data),
  };
}

export async function importWorkspace(db, actor, raw) {
  const value = isObject(raw?.data) ? raw.data : raw;
  requireValue(
    isObject(value) && Array.isArray(value.Businesses),
    "Select a Zipyza workspace backup",
  );
  const data = normalizeWorkspace(value);
  for (const section of SECTIONS) {
    const used = new Set();
    for (const record of data[section]) {
      requireValue(isObject(record), "Invalid record in " + section);
      if (!idValid(record.id)) record.id = randomUUID();
      requireValue(!used.has(record.id), "Duplicate record ID in " + section);
      used.add(record.id);
    }
  }
  return db.transaction(async (connection) => {
    const state = await readWorkspace(connection, true);
    requireValue(
      !SECTIONS.some(
        (section) => section !== "History" && state.data[section].length,
      ),
      "Restore requires an empty workspace",
      409,
    );
    await storeImages(connection, data);
    return persistWorkspace(connection, state, data, actor, {
      action: "Restored from backup",
    });
  });
}
