import { randomUUID } from "node:crypto";
import {
  AppError,
  amount,
  businessDate,
  cents,
  expensePaid,
  invoicePaid,
  isActive,
  isObject,
  ledger,
  requireValue,
  text,
  validDate,
} from "../domain/model.js";
import {
  can,
  PERMISSIONS,
  permittedBusinesses,
} from "../domain/permissions.js";
import {
  membershipConfig,
  normalizeExpense,
  normalizeSale,
  recordReceipt,
  settleSale,
} from "../domain/finance.js";
import { passwordHash, checkPassword, supabase } from "./auth.js";
import { writeAudit } from "./audit.js";
import { storeImages } from "./attachments.js";
import { persistWorkspace, readWorkspace } from "./workspace.js";

const staffFields = "id,email,login_id,name,phone,plan,active,created_at";

export async function staffList(db) {
  return (
    await db.query(
      "SELECT " + staffFields + " FROM zipyza_app.staff ORDER BY name",
    )
  ).rows;
}

function validPlan(plan, workspace) {
  requireValue(
    isObject(plan) && Object.keys(plan).length,
    "Choose at least one business",
  );
  const accepted = {};
  for (const [business, permissions] of Object.entries(plan)) {
    requireValue(
      workspace.Businesses.some(
        (row) => row.name === business && isActive(row),
      ) && isObject(permissions),
      "Choose active businesses for staff access",
    );
    const entries = Object.entries(permissions);
    requireValue(
      entries.every(
        ([module, level]) =>
          Object.hasOwn(PERMISSIONS, module) &&
          PERMISSIONS[module].includes(level),
      ),
      "Choose permissions supported by each module",
    );
    Object.defineProperty(accepted, business, {
      value: Object.fromEntries(
        entries.filter(([, level]) => level !== "none"),
      ),
      enumerable: true,
    });
  }
  return accepted;
}

function staffDetails(input) {
  const name = text(input.name, 120);
  const phone = text(input.phone || input.mobile, 20);
  const loginId = text(input.loginId, 64);
  requireValue(name, "Enter a staff name");
  requireValue(
    !phone || /^\+?[0-9]{10,15}$/.test(phone),
    "Enter a valid staff phone number",
  );
  requireValue(
    /^[A-Za-z0-9_.@-]{3,64}$/.test(loginId),
    "Use a staff login ID with 3–64 letters, numbers, dots, underscores, at signs, or dashes",
  );
  return { name, phone, loginId };
}

export async function createStaff(db, config, actor, input) {
  const details = staffDetails(input);
  const email = text(input.email, 254).toLowerCase();
  requireValue(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), "Enter a valid email");
  requireValue(
    email !== actor.email?.toLowerCase() &&
      details.loginId.toLowerCase() !== actor.email?.toLowerCase(),
    "Use a different email and login ID from the owner",
  );
  const authUserId = text(input.authUserId);
  if (authUserId) {
    requireValue(
      config.mode === "live" &&
        /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(authUserId),
      "Enter the existing Supabase user UUID",
    );
  } else checkPassword(input.password);
  const plan = validPlan(input.plan, (await readWorkspace(db)).data);
  const duplicate = await db.query(
    "SELECT id FROM zipyza_app.staff WHERE lower(email) IN (lower($1),lower($2)) OR lower(login_id) IN (lower($1),lower($2))",
    [email, details.loginId],
  );
  requireValue(
    !duplicate.rows.length,
    "That staff email or login ID is already in use",
    409,
  );
  let id = randomUUID();
  let createdInAuth = false;
  try {
    if (config.mode === "live") {
      const admin = supabase(config, true).auth.admin;
      const { data, error } = authUserId
        ? await admin.getUserById(authUserId)
        : await admin.createUser({
            email,
            password: input.password,
            email_confirm: true,
            user_metadata: { full_name: details.name },
          });
      requireValue(
        !error &&
          data?.user?.id !== config.ownerId &&
          data?.user?.email?.toLowerCase() === email,
        authUserId
          ? "User ID and email must match an existing staff user"
          : "Unable to provision the user in Supabase Auth",
      );
      id = data.user.id;
      createdInAuth = !authUserId;
    }
    const hash =
      config.mode === "demo" ? await passwordHash(input.password) : null;
    return await db.transaction(async (connection) => {
      const {
        rows: [staff],
      } = await connection.query(
        "INSERT INTO zipyza_app.staff(id,email,login_id,name,phone,plan,password_hash) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING " +
          staffFields,
        [
          id,
          email,
          details.loginId,
          details.name,
          details.phone,
          JSON.stringify(plan),
          hash,
        ],
      );
      await writeAudit(
        connection,
        actor,
        "Staff Management",
        id,
        authUserId ? "Staff account linked" : "Staff account created",
        null,
        staff,
      );
      return staff;
    });
  } catch (error) {
    if (createdInAuth) {
      const removal = await supabase(config, true)
        .auth.admin.deleteUser(id)
        .catch(() => null);
      if (!removal || removal.error)
        console.error(
          "Zipyza could not clean up an unfinished staff account:",
          id,
        );
    }
    if (error.code === "23505")
      throw new AppError("That staff email or login ID is already in use", 409);
    throw error;
  }
}

export async function editStaff(db, config, actor, input) {
  requireValue(
    /^[0-9a-f-]{36}$/i.test(input.id || "") && input.id !== config.ownerId,
    "Invalid staff account",
  );
  try {
    return await db.transaction(async (connection) => {
      const {
        rows: [previous],
      } = await connection.query(
        "SELECT " +
          staffFields +
          " FROM zipyza_app.staff WHERE id=$1 FOR UPDATE",
        [input.id],
      );
      requireValue(previous, "Staff account unavailable", 404);
      if (typeof input.active === "boolean") {
        await connection.query(
          "UPDATE zipyza_app.staff SET active=$2 WHERE id=$1",
          [previous.id, input.active],
        );
        if (!input.active)
          await connection.query(
            "DELETE FROM zipyza_app.sessions WHERE user_id=$1",
            [previous.id],
          );
        await writeAudit(
          connection,
          actor,
          "Staff Management",
          previous.id,
          input.active ? "Staff access enabled" : "Staff access disabled",
          previous,
          { ...previous, active: input.active },
        );
      } else {
        const details = staffDetails({
          name: input.name ?? previous.name,
          phone: input.phone ?? previous.phone,
          loginId: input.loginId ?? previous.login_id,
        });
        const plan = validPlan(
          input.plan,
          (await readWorkspace(connection)).data,
        );
        const {
          rows: [next],
        } = await connection.query(
          "UPDATE zipyza_app.staff SET name=$2,phone=$3,login_id=$4,plan=$5 WHERE id=$1 RETURNING " +
            staffFields,
          [
            previous.id,
            details.name,
            details.phone,
            details.loginId,
            JSON.stringify(plan),
          ],
        );
        await writeAudit(
          connection,
          actor,
          "Staff Management",
          previous.id,
          "Staff permissions updated",
          previous,
          next,
        );
      }
      return { ok: true };
    });
  } catch (error) {
    if (error.code === "23505")
      throw new AppError("That staff login ID is already in use", 409);
    throw error;
  }
}

const project = (row, fields) =>
  Object.fromEntries(
    fields
      .filter((field) => row[field] !== undefined)
      .map((field) => [field, row[field]]),
  );
const contact = [
  "id",
  "name",
  "room",
  "phone",
  "email",
  "property",
  "address",
  "type",
  "customerType",
  "remarks",
  "createdAt",
  "zArchived",
];
const subscriptionFields = [
  "id",
  "customer",
  "business",
  "package",
  "amount",
  "start",
  "end",
  "status",
  "cycleType",
  "cycleLength",
  "billingMode",
  "renewal",
  "deactivationDate",
  "remarks",
];
const invoiceFields = [
  "id",
  "number",
  "customer",
  "business",
  "package",
  "start",
  "end",
  "amount",
  "date",
  "status",
];
const sum = (records) =>
  records.reduce((total, row) => total + (Number(row.amount) || 0), 0);

export async function staffView(db, actor, params) {
  const w = (await readWorkspace(db)).data;
  const plan = Object.fromEntries(
    Object.entries(actor.plan || {}).filter(([name]) =>
      w.Businesses.some((row) => row.name === name && isActive(row)),
    ),
  );
  const module = params.get("module");
  if (!module) {
    return {
      name: actor.name,
      plan,
      businesses: Object.keys(plan),
      modules: Object.keys(PERMISSIONS).filter(
        (name) => permittedBusinesses(plan, name).length,
      ),
      properties: w.Properties.filter(
        (row) =>
          isActive(row) &&
          (!row.business || can(plan, row.business, "New Entry", "add")),
      ).map((row) => row.name),
    };
  }
  const selected = params.get("business") || "";
  const businesses = permittedBusinesses(plan, module, selected);
  requireValue(
    businesses.length,
    "This module is unavailable for the selected business",
    403,
  );
  const scope = (row) => businesses.includes(row.business);
  const invoices = w.Invoices.filter((row) => scope(row) && !row.voided);
  const subscriptions = w.Subscriptions.filter(scope);
  const customerIds = new Set(
    [...invoices, ...subscriptions].map((row) => row.customer),
  );
  const receipts = w.Payments.filter(
    (row) =>
      scope(row) || invoices.some((invoice) => invoice.id === row.invoice),
  );
  const packages = w.Packages.filter((row) => scope(row) && isActive(row)).map(
    (row) =>
      project(row, ["id", "business", "name", "amount", "days", "status"]),
  );
  const data = { rows: [] };
  switch (module) {
    case "Dashboard": {
      const expenses = w.Expenses.filter(scope);
      const sales = w["Daily Sales"].filter(scope);
      const collected =
        sum(receipts) + sum(sales.filter((row) => row.status === "Paid"));
      data.rows = [
        {
          Invoiced: sum(invoices),
          Collection: collected,
          Outstanding:
            invoices.reduce(
              (total, row) =>
                total +
                Math.max(0, Number(row.amount) - invoicePaid(w, row.id)),
              0,
            ) + sum(sales.filter((row) => row.status === "Pending")),
          Expenses: sum(expenses),
          "Advance Payment (unadjusted)": sum(
            receipts.filter((row) => row.advance && !row.invoice),
          ),
          "POS sales": sum(sales),
          "Cash receipts less paid expenses":
            collected -
            expenses.reduce((total, row) => total + expensePaid(row), 0),
        },
      ];
      break;
    }
    case "New Entry":
      data.rows = w["Pending Entries"].filter(
        (row) =>
          scope(row) &&
          row.type === "Tenant" &&
          (row.createdById
            ? row.createdById === actor.id
            : row.createdBy === actor.name),
      );
      break;
    case "Pending Action":
      data.rows = w["Pending Entries"].filter(
        (row) => scope(row) && row.type === "Tenant",
      );
      data.packages = packages;
      break;
    case "Tenants":
      data.customers = w.Customers.filter(
        (row) => customerIds.has(row.id) && !row.zArchived,
      ).map((row) => project(row, contact));
      data.rows = data.customers;
      data.subscriptions = subscriptions.map((row) =>
        project(row, subscriptionFields),
      );
      data.invoices = invoices
        .filter(
          (row) =>
            can(plan, row.business, "Invoices") ||
            can(plan, row.business, "Pending Payments"),
        )
        .map((row) => project(row, invoiceFields));
      data.payments = receipts
        .filter(
          (row) =>
            can(plan, row.business, "Received Payments") ||
            can(plan, row.business, "Customer Ledger"),
        )
        .map((row) =>
          project(row, [
            "id",
            "date",
            "business",
            "customer",
            "invoice",
            "mode",
            "amount",
          ]),
        );
      data.packages = packages;
      break;
    case "Subscriptions":
      data.rows = subscriptions.map((row) => project(row, subscriptionFields));
      data.customers = w.Customers.filter((row) => customerIds.has(row.id)).map(
        (row) => project(row, ["id", "name", "room"]),
      );
      break;
    case "Invoices":
      data.rows = invoices.map((row) => project(row, invoiceFields));
      data.customers = w.Customers.filter((row) => customerIds.has(row.id)).map(
        (row) => project(row, ["id", "name", "room"]),
      );
      break;
    case "Pending Payments":
      data.rows = invoices
        .map((row) => ({
          ...project(row, invoiceFields),
          pending: Math.max(
            0,
            (cents(row.amount) - cents(invoicePaid(w, row.id))) / 100,
          ),
        }))
        .filter((row) => row.pending > 0);
      data.customers = w.Customers.filter((row) =>
        data.rows.some((invoice) => invoice.customer === row.id),
      ).map((row) => project(row, ["id", "name", "room"]));
      data.requests = w["Change Requests"]
        .filter(
          (row) =>
            scope(row) &&
            row.status === "Pending" &&
            row.type === "Payment Verification",
        )
        .map((row) => project(row, ["record", "type"]));
      break;
    case "Received Payments":
      data.rows = receipts.map((row) =>
        project(row, [
          "id",
          "invoice",
          "customer",
          "business",
          "receiptId",
          "date",
          "mode",
          "amount",
          "adjustedAt",
        ]),
      );
      data.customers = w.Customers.filter((row) =>
        data.rows.some((payment) => payment.customer === row.id),
      ).map((row) => project(row, ["id", "name", "room"]));
      data.invoices = invoices.map((row) => project(row, ["id", "number"]));
      break;
    case "Customer Ledger":
      data.rows = ledger({ ...w, Invoices: invoices, Payments: receipts });
      break;
    case "Deactivation":
      data.rows = subscriptions
        .filter((row) => row.deactivationDate || row.status === "Deactivated")
        .map((row) => ({
          date: row.deactivationDate || row.deactivatedAt,
          business: row.business,
          status: row.status,
          name:
            w.Customers.find((customer) => customer.id === row.customer)
              ?.name || row.customer,
        }));
      break;
    case "Change Approval":
      data.rows = w["Change Requests"]
        .filter(
          (row) =>
            scope(row) &&
            !["Master Edit", "Master Deactivate"].includes(row.type),
        )
        .map((row) =>
          project(row, ["id", "name", "business", "type", "date", "status"]),
        );
      break;
    case "Vendors":
      data.rows = w.Vendors.filter(scope).map((row) =>
        project(row, ["id", "name", "business", "category", "phone", "status"]),
      );
      break;
    case "Expenses":
    case "POS Expenses":
      data.rows = w.Expenses.filter(scope).map((row) => ({
        ...project(row, [
          "id",
          "business",
          "date",
          "billNumber",
          "category",
          "vendor",
          "description",
          "amount",
          "mode",
          "items",
          "remarks",
        ]),
        vendorPayments: [{ amount: expensePaid(row) }],
      }));
      data.vendors = w.Vendors.filter((row) => scope(row) && isActive(row)).map(
        (row) => project(row, ["id", "name", "business", "status"]),
      );
      break;
    case "POS Daily Sales":
      data.rows = w["Daily Sales"].filter(scope);
      data.menu = w["Restaurant Menu"].filter(
        (row) => scope(row) && isActive(row),
      );
      data.businesses = businesses;
      break;
    case "POS Menu":
      data.rows = w["Restaurant Menu"]
        .filter(scope)
        .map((row) =>
          project(row, [
            "id",
            "name",
            "business",
            "category",
            "unit",
            "amount",
            "status",
          ]),
        );
      break;
    case "Reports":
      data.rows = invoices.map((row) => ({
        number: row.number || row.id,
        business: row.business,
        start: row.start,
        end: row.end,
        amount: row.amount,
      }));
      break;
    default:
      throw new AppError("Unknown staff module", 404);
  }
  return data;
}

async function staffChange(db, actor, callback) {
  return db.transaction(async (connection) => {
    const {
      rows: [staff],
    } = await connection.query(
      "SELECT id,name,plan FROM zipyza_app.staff WHERE id=$1 AND active FOR SHARE",
      [actor.id],
    );
    requireValue(staff, "Staff access is unavailable", 403);
    const current = await readWorkspace(connection, true);
    const data = structuredClone(current.data);
    const result = await callback(data, staff);
    await storeImages(connection, result);
    await persistWorkspace(connection, current, data, staff);
    return result;
  });
}

function recordHistory(data, staff, operation, record) {
  data.History.push({
    id: randomUUID(),
    action: operation,
    record,
    date: new Date().toISOString(),
    actor: staff.name,
  });
}

export async function submitStaffAction(db, actor, input) {
  const { module, business, id, values: v = {} } = input;
  return staffChange(db, actor, (data, staff) => {
    requireValue(
      can(staff.plan, business, module, id ? "edit" : "add"),
      "Access denied for this business and action",
      403,
    );
    requireValue(
      data.Businesses.some((row) => row.name === business && isActive(row)),
      "Choose an active business",
    );
    const today = businessDate();
    let result;
    let action;
    if (module === "New Entry" && !id) {
      const phone = text(v.phone).replace(/\D/g, "");
      const name = text(v.name);
      const room = text(v.room);
      const property = text(v.property);
      requireValue(
        v.type === "Tenant" &&
          name &&
          room &&
          /^\d{10}$/.test(phone) &&
          ["Tenant", "Outside Customer"].includes(v.customerType),
        "Enter the tenant name, room, type, and 10 digit mobile",
      );
      requireValue(
        !property ||
          data.Properties.some(
            (row) =>
              row.name === property &&
              isActive(row) &&
              (!row.business || row.business === business),
          ),
        "Choose a property for this business",
      );
      requireValue(
        !data["Pending Entries"].some(
          (row) =>
            row.type === "Tenant" &&
            row.phone === phone &&
            row.business === business,
        ),
        "This tenant already has a pending entry",
        409,
      );
      result = {
        id: randomUUID(),
        type: "Tenant",
        business,
        name,
        room,
        property,
        phone,
        address: text(v.address),
        email: text(v.email),
        customerType: v.customerType,
        remarks: text(v.remarks),
        status: "Configuration Pending",
        createdAt: today,
        createdBy: staff.name,
        createdById: staff.id,
      };
      result.entrySourceId = result.id;
      data["Pending Entries"].push(result);
      action = "Entry created";
    } else if (module === "Pending Payments" && !id) {
      const invoice = data.Invoices.find(
        (row) => row.id === v.invoice && row.business === business,
      );
      requireValue(invoice, "Invoice unavailable", 404);
      requireValue(
        !data["Change Requests"].some(
          (row) =>
            row.record === invoice.id &&
            row.type === "Payment Verification" &&
            row.status === "Pending",
        ),
        "A payment request is already pending",
        409,
      );
      const config = {
        amount: amount(v.amount),
        date: v.date,
        mode: text(v.mode),
        reference: text(v.reference),
        remarks: text(v.remarks),
      };
      recordReceipt(
        structuredClone(data),
        invoice,
        config,
        staff.name,
        randomUUID,
      );
      requireValue(
        String(v.proof || "").length <= 140000,
        "Payment evidence must be under 100 KB",
      );
      result = {
        id: randomUUID(),
        record: invoice.id,
        customer: invoice.customer,
        business,
        name:
          data.Customers.find((row) => row.id === invoice.customer)?.name ||
          invoice.customer,
        date: today,
        requestedBy: staff.name,
        remarks: config.remarks,
        config,
        proof: v.proof || "",
        type: "Payment Verification",
        status: "Pending",
      };
      data["Change Requests"].push(result);
      action = "Payment verification requested";
    } else if (["Expenses", "POS Expenses"].includes(module)) {
      const existing = id
        ? data.Expenses.find(
            (row) => row.id === id && row.business === business,
          )
        : null;
      requireValue(!id || existing, "Expense unavailable", 404);
      const expenseId = existing?.id || randomUUID();
      const expense = normalizeExpense(
        data,
        business,
        v,
        staff.name,
        expenseId,
      );
      requireValue(
        !existing ||
          (text(v.reason) &&
            cents(expense.amount) >= cents(expensePaid(existing))),
        "Enter a reason and keep the total at least as high as payments received",
      );
      requireValue(
        !data["Change Requests"].some(
          (row) =>
            row.status === "Pending" &&
            row.business === business &&
            (row.record === expenseId ||
              (expense.vendor &&
                row.config?.vendor === expense.vendor &&
                text(row.config.billNumber).toLowerCase() ===
                  expense.billNumber.toLowerCase())),
        ),
        "This expense already has a pending request",
        409,
      );
      result = {
        id: randomUUID(),
        record: expenseId,
        business,
        name: expense.description,
        date: today,
        status: "Pending",
        type: existing ? "Expense Edit" : "Expense Add",
        requestedBy: staff.name,
        remarks: text(v.reason || v.remarks),
        config: {
          ...expense,
          paid: expensePaid(expense),
          mode: text(v.mode),
          reference: text(v.reference),
        },
        ...(existing
          ? {
              beforeExpense: {
                amount: existing.amount,
                paid: expensePaid(existing),
                vendor: existing.vendor || "",
                billNumber: existing.billNumber || "",
              },
            }
          : {}),
      };
      data["Change Requests"].push(result);
      action = result.type + " requested";
    } else {
      throw new AppError("This staff action is unavailable", 403);
    }
    recordHistory(data, staff, action, result.id);
    return result;
  });
}

export async function submitStaffRequest(db, actor, input) {
  const { kind, id, business, values: v = {} } = input;
  return staffChange(db, actor, (data, staff) => {
    const activation = kind === "Activation";
    const add = kind === "Subscription Add";
    const action = add ? "add" : "edit";
    const allowed = (b, permission) =>
      can(
        staff.plan,
        b,
        activation ? "Pending Action" : "Tenants",
        permission,
      ) ||
      (kind === "Subscription" && can(staff.plan, b, "Deactivation", "edit"));
    requireValue(
      allowed(business, action) || (activation && allowed(business, "add")),
      "Access denied for this request",
      403,
    );
    const config = () => {
      const nextBusiness = text(v.business) || business;
      const start = text(v.start);
      const renewal = text(v.renewal);
      const billingMode = text(v.billingMode);
      const packageName = text(v.package);
      const cycle = membershipConfig({ ...v, start, renewal });
      const end = cycle.end || (renewal === "Yes" ? "9999-12-31" : text(v.end));
      requireValue(
        allowed(nextBusiness, action) ||
          (activation && allowed(nextBusiness, "add")),
        "Destination access is required",
        403,
      );
      requireValue(
        validDate(start) &&
          validDate(end) &&
          start <= end &&
          ["Yes", "No"].includes(renewal) &&
          ["Manual", "Auto"].includes(billingMode) &&
          data.Businesses.some(
            (row) => row.name === nextBusiness && isActive(row),
          ) &&
          data.Packages.some(
            (row) =>
              row.name === packageName &&
              row.business === nextBusiness &&
              isActive(row),
          ),
        "Check the package, dates, and business",
      );
      return {
        business: nextBusiness,
        package: packageName,
        cycleType: v.cycleType || "Calendar Monthly",
        start,
        end,
        renewal,
        billingMode,
        amount: amount(v.amount),
        remarks: text(v.remarks),
        ...cycle,
      };
    };
    if (activation) {
      const pending = data["Pending Entries"].find(
        (row) =>
          row.id === id &&
          row.business === business &&
          row.type === "Tenant" &&
          row.status === "Configuration Pending",
      );
      requireValue(pending, "Entry unavailable", 404);
      const values = config();
      requireValue(
        values.business === business,
        "Use the entry's assigned business",
      );
      Object.assign(pending, {
        status: "Awaiting Approval",
        config: values,
        submittedBy: staff.name,
      });
      recordHistory(data, staff, "Tenant configuration submitted", id);
      return pending;
    }
    const subscription = data.Subscriptions.find(
      (row) => row.id === id && row.business === business,
    );
    const customer = data.Customers.find(
      (row) =>
        row.id === (subscription ? subscription.customer : id) &&
        !row.zArchived,
    );
    const scoped = (row) =>
      row.customer === customer?.id && row.business === business;
    requireValue(
      customer &&
        (data.Subscriptions.some(scoped) || data.Invoices.some(scoped)),
      "Tenant unavailable",
      404,
    );
    requireValue(
      !data["Change Requests"].some(
        (row) =>
          row.record === id &&
          ["Pending", "Scheduled", "Transfer Blocked"].includes(row.status),
      ),
      "A request is already pending",
      409,
    );
    const reason = text(v.reason);
    requireValue(reason, "A reason is required");
    const request = {
      id: randomUUID(),
      record: id,
      customer: customer.id,
      name: customer.name,
      business,
      type: kind,
      date: businessDate(),
      remarks: reason,
      status: "Pending",
      requestedBy: staff.name,
    };
    if (add) {
      requireValue(id === customer.id, "Choose a tenant");
      request.config = config();
      request.business = request.config.business;
    } else if (kind === "Tenant Edit") {
      requireValue(id === customer.id, "Choose a tenant");
      const linked = [...data.Subscriptions, ...data.Invoices].filter(
        (row) => row.customer === id,
      );
      requireValue(
        linked.every((row) => allowed(row.business, "edit")),
        "Shared tenants require edit access for each business",
        403,
      );
      const keys = [
        "name",
        "room",
        "phone",
        "email",
        "address",
        "property",
        "type",
        "remarks",
      ];
      const updated = Object.fromEntries(
        keys.map((key) => [key, text(v[key])]),
      );
      requireValue(
        updated.name &&
          updated.room &&
          /^\d{10}$/.test(updated.phone) &&
          ["Tenant", "Outside Customer"].includes(updated.type) &&
          !data.Customers.some(
            (row) => row.id !== id && row.phone === updated.phone,
          ),
        "Check the tenant details and mobile number",
      );
      request.changes = keys
        .filter((key) => updated[key] !== (customer[key] ?? ""))
        .map((field) => ({
          field,
          old: customer[field] ?? "",
          next: updated[field],
        }));
    } else if (kind === "Subscription Edit") {
      requireValue(
        subscription &&
          isActive(subscription) &&
          !subscription.deactivationDate &&
          (!subscription.cycleType ||
            subscription.cycleType === "Calendar Monthly"),
        "This subscription needs an owner billing adjustment",
      );
      const updated = config();
      const keys = [
        "business",
        "package",
        "amount",
        "start",
        "end",
        "renewal",
        "billingMode",
        "remarks",
      ];
      request.changes = keys
        .filter(
          (key) =>
            String(updated[key] ?? "") !== String(subscription[key] ?? ""),
        )
        .map((field) => ({
          field,
          old: subscription[field] ?? "",
          next: updated[field],
        }));
    } else if (kind === "Subscription") {
      requireValue(
        subscription &&
          isActive(subscription) &&
          !subscription.deactivationDate &&
          validDate(v.date) &&
          v.date >= subscription.start &&
          (subscription.renewal === "Yes" || v.date <= subscription.end),
        "Enter a valid deactivation date",
      );
      request.date = v.date;
    } else throw new AppError("This type of request is unavailable");
    requireValue(
      !request.changes || request.changes.length,
      "There are no changes to review",
    );
    data["Change Requests"].push(request);
    recordHistory(data, staff, "Change submitted for approval", id);
    return request;
  });
}

export async function savePosSale(db, actor, input) {
  const { business, id, values = {} } = input;
  const action = id ? "edit" : "add";
  const change = (data, current) => {
    requireValue(
      actor.owner || can(current.plan, business, "POS Daily Sales", action),
      "Access denied for this POS action",
      403,
    );
    let sale;
    if (id) {
      sale = data["Daily Sales"].find(
        (row) => row.id === id && row.business === business,
      );
      requireValue(sale, "Sale unavailable", 404);
      settleSale(sale, values);
    } else {
      sale = normalizeSale(data, business, values, randomUUID());
      data["Daily Sales"].push(sale);
    }
    recordHistory(
      data,
      current,
      id ? "POS sale settled" : "POS sale created",
      sale.id,
    );
    return sale;
  };
  if (!actor.owner) return staffChange(db, actor, change);
  return db.transaction(async (connection) => {
    const state = await readWorkspace(connection, true);
    const data = structuredClone(state.data);
    const sale = change(data, actor);
    await persistWorkspace(connection, state, data, actor);
    return sale;
  });
}
