import { randomUUID } from "node:crypto";
import { businessDate, isActive } from "../domain/model.js";
import { createInvoices, invoiceCandidates } from "../domain/finance.js";
import { applyTransfer } from "../domain/transfers.js";
import { database } from "./db.js";
import { persistWorkspace, readWorkspace } from "./workspace.js";

const INTERVAL = 15 * 60 * 1000;
const workerKey = Symbol.for("zipyza.billing-worker");
const worker = (globalThis[workerKey] ??= {});

export function applyBilling(
  workspace,
  day = businessDate(),
  now = new Date(),
) {
  const actor = "Scheduled billing";
  let transfers = 0,
    deactivations = 0,
    blocked = 0;
  for (const subscription of workspace.Subscriptions) {
    if (
      isActive(subscription) &&
      subscription.status !== "Scheduled" &&
      subscription.renewal === "Yes" &&
      !subscription.deactivationDate &&
      !subscription.transferClosed &&
      subscription.end !== "9999-12-31" &&
      !workspace["Change Requests"].some(
        (request) =>
          request.record === subscription.id && request.status === "Scheduled",
      )
    ) {
      subscription.initialEnd ??= subscription.end;
      subscription.end = "9999-12-31";
    }
  }
  const due = workspace["Change Requests"].filter(
    (request) =>
      request.status === "Scheduled" &&
      request.scheduledTransfer?.next?.start <= day,
  );
  for (const scheduled of due) {
    const copy = structuredClone(workspace);
    const request = copy["Change Requests"].find(
      (row) => row.id === scheduled.id,
    );
    try {
      const { source, next } = request.scheduledTransfer;
      const current = copy.Subscriptions.find(
        (row) => row.id === request.record,
      );
      if (
        !source ||
        !current ||
        Object.keys(source).some(
          (key) => JSON.stringify(source[key]) !== JSON.stringify(current[key]),
        )
      ) {
        throw Error("Source subscription changed after approval");
      }
      applyTransfer(copy, current, next, request, randomUUID);
      request.status = "Approved";
      request.executedAt = now.toISOString();
      delete request.scheduledTransfer;
      copy.History.push({
        id: randomUUID(),
        record: current.id,
        actor,
        date: now.toISOString(),
        action: "Scheduled transfer executed",
      });
      Object.assign(workspace, copy);
      transfers++;
    } catch (error) {
      const record = workspace["Change Requests"].find(
        (row) => row.id === scheduled.id,
      );
      record.status = "Transfer Blocked";
      record.executionError = error.message;
      blocked++;
    }
  }
  for (const request of workspace["Change Requests"]) {
    if (
      request.type !== "Subscription" ||
      request.status !== "Scheduled" ||
      request.date >= day
    )
      continue;
    const subscription = workspace.Subscriptions.find(
      (row) =>
        row.id === request.record && row.deactivationDate === request.date,
    );
    if (!subscription) continue;
    subscription.status = "Deactivated";
    subscription.deactivatedAt = request.date;
    request.status = "Approved";
    request.executedAt = now.toISOString();
    deactivations++;
  }
  const invoices = createInvoices(
    workspace,
    invoiceCandidates(workspace, { to: day, day, mode: "Auto" }),
    day,
    randomUUID,
    "Auto",
  );
  return { invoices: invoices.length, transfers, deactivations, blocked };
}

export async function runBilling(db, { force = false } = {}) {
  const actor = { id: "system", name: "Scheduled billing" };
  return db.transaction(async (connection) => {
    const snapshot = await readWorkspace(connection, true);
    if (
      !force &&
      snapshot.billedAt &&
      Date.now() - new Date(snapshot.billedAt).getTime() < INTERVAL
    )
      return { skipped: true, billedAt: snapshot.billedAt };
    const data = structuredClone(snapshot.data);
    const result = applyBilling(data);
    const saved = await persistWorkspace(connection, snapshot, data, actor, {
      billed: true,
      action: "Billing run",
    });
    return { ...result, billedAt: saved.billedAt };
  });
}

export function startBillingWorker() {
  if (worker.interval) return;
  async function tick() {
    if (worker.busy) return;
    worker.busy = true;
    try {
      await runBilling(await database());
    } catch (error) {
      console.error("Zipyza billing:", error.message);
    } finally {
      worker.busy = false;
    }
  }
  worker.interval = setInterval(tick, INTERVAL);
  worker.interval.unref();
  void tick();
}
