import {
  cents,
  isActive,
  requireValue,
  shiftDate,
  validDate,
} from "./model.js";
import { nextInvoiceNumber } from "./finance.js";

const days = (start, end) =>
  1 + (Date.parse(end) - Date.parse(start)) / 86400000;

function financialCents(value) {
  const rounded = cents(value);
  requireValue(
    Number.isSafeInteger(rounded) && rounded >= 0,
    "Invalid existing financial amount",
  );
  return rounded;
}

export function planTransfer(workspace, source, destination) {
  requireValue(
    validDate(destination.start) &&
      validDate(destination.end) &&
      destination.start >= source.start &&
      destination.start <= shiftDate(source.end, 1) &&
      destination.end >= destination.start,
    "Transfer dates are outside the subscription",
  );
  return workspace.Invoices.filter(
    (invoice) =>
      !invoice.voided &&
      invoice.subscription === source.id &&
      invoice.end >= destination.start,
  ).map((invoice) => {
    requireValue(
      invoice.business === source.business &&
        invoice.customer === source.customer &&
        validDate(invoice.start) &&
        validDate(invoice.end) &&
        invoice.start <= invoice.end &&
        invoice.end <= destination.end,
      "The destination must cover existing invoices through " + invoice.end,
    );
    const start =
      invoice.start > destination.start ? invoice.start : destination.start;
    requireValue(
      !workspace.Invoices.some(
        (row) =>
          row.id !== invoice.id &&
          !row.voided &&
          row.customer === source.customer &&
          row.business === destination.business &&
          row.start <= invoice.end &&
          row.end >= start,
      ),
      "An invoice already covers the destination dates",
    );
    const total = financialCents(invoice.amount);
    const old = Math.round(
      (total * Math.max(0, days(invoice.start, shiftDate(start, -1)))) /
        days(invoice.start, invoice.end),
    );
    const moved = total - old;
    requireValue(
      moved > 0 && (start === invoice.start || old > 0),
      "Invoice amount is too small to split",
    );
    let paid = 0;
    let movedPaid = 0;
    const parts = workspace.Payments.filter(
      (payment) => payment.invoice === invoice.id,
    ).map((payment) => {
      requireValue(
        (!payment.customer || payment.customer === source.customer) &&
          (!payment.business || payment.business === source.business),
        "Payment ownership mismatch",
      );
      const value = financialCents(payment.amount);
      paid += value;
      const nextMoved = Math.round((paid * moved) / total);
      const move = nextMoved - movedPaid;
      movedPaid = nextMoved;
      return { payment, move, keep: value - move };
    });
    requireValue(
      paid <= total && movedPaid <= moved && paid - movedPaid <= old,
      "Reconcile overpaid source invoices before transferring",
    );
    requireValue(
      !workspace["Change Requests"].some(
        (request) =>
          request.record === invoice.id && request.status === "Pending",
      ),
      "Resolve pending invoice changes before transferring",
    );
    return { invoice, start, old, moved, parts };
  });
}

export function applyTransfer(workspace, source, next, request, newId) {
  requireValue(
    workspace.Businesses.some(
      (row) => row.name === next.business && isActive(row),
    ) &&
      workspace.Packages.some(
        (row) =>
          row.business === next.business &&
          row.name === next.package &&
          isActive(row),
      ),
    "Destination business or package is unavailable",
  );
  requireValue(
    !workspace.Subscriptions.some(
      (sub) =>
        sub.id !== source.id &&
        sub.customer === source.customer &&
        sub.business === next.business &&
        isActive(sub) &&
        sub.start <= next.end &&
        sub.end >= next.start,
    ),
    "Overlapping subscription at the destination",
  );
  const plan = planTransfer(workspace, source, next);
  const newSubscription = newId();
  const history = {
    beforeSubscription: structuredClone(source),
    invoices: [],
    payments: [],
  };
  for (const { invoice, start, old, moved, parts } of plan) {
    history.invoices.push(structuredClone(invoice));
    const dest = old
      ? {
          ...invoice,
          id: "INV-" + newId(),
          number: nextInvoiceNumber(workspace),
        }
      : invoice;
    Object.assign(dest, {
      subscription: newSubscription,
      business: next.business,
      package: next.package,
      start,
      amount: moved / 100,
      transferRequest: request.id,
    });
    if (old) {
      invoice.end = shiftDate(start, -1);
      invoice.amount = old / 100;
      workspace.Invoices.push(dest);
    }
    for (const { payment, move, keep } of parts) {
      history.payments.push(structuredClone(payment));
      if (!move) continue;
      const allocation = {
        invoice: dest.id,
        business: next.business,
        amount: move / 100,
        transferRequest: request.id,
      };
      if (keep) {
        payment.amount = keep / 100;
        workspace.Payments.push({
          ...payment,
          ...allocation,
          id: newId(),
          transferredFrom: payment.id,
        });
      } else Object.assign(payment, allocation);
    }
    for (const entry of new Set([invoice, dest])) {
      const paid = workspace.Payments.filter(
        (payment) => payment.invoice === entry.id,
      ).reduce((sum, payment) => sum + cents(payment.amount), 0);
      entry.status =
        paid >= cents(entry.amount) ? "Paid" : paid > 0 ? "Partial" : "Unpaid";
    }
  }
  source.renewal = "No";
  if (next.start === source.start) {
    Object.assign(source, {
      status: "Deactivated",
      transferClosed: true,
      deactivatedAt: next.start,
    });
  } else source.end = shiftDate(next.start, -1);
  workspace.Subscriptions.push({
    ...next,
    id: newSubscription,
    customer: source.customer,
    status: "Active",
    transferredFrom: source.id,
  });
  request.transferHistory = history;
  request.transferTo = newSubscription;
}
