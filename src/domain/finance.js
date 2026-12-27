import {
  AppError,
  PAYMENT_MODES,
  amount,
  businessDate,
  cents,
  expensePaid,
  invoicePaid,
  isActive,
  monthEnd,
  requireValue,
  shiftDate,
  text,
  validDate,
} from "./model.js";

export function membershipBoundary(start, type, length, index) {
  if (type === "Package Days") return shiftDate(start, length * index);
  const date = new Date(start);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + length * index);
  const last = new Date(date);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, last.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

export function membershipConfig(values) {
  const cycleType = values.cycleType || "Calendar Monthly";
  if (cycleType === "Calendar Monthly") return {};
  requireValue(
    ["Package Days", "Package Months"].includes(cycleType),
    "Choose a billing cycle",
  );
  const cycleLength = Number(values.cycleLength);
  requireValue(
    Number.isInteger(cycleLength) &&
      cycleLength > 0 &&
      cycleLength <= (cycleType === "Package Days" ? 3660 : 120),
    "Enter a valid package duration",
  );
  requireValue(validDate(values.start), "Enter a valid start date");
  const end =
    values.renewal === "Yes"
      ? "9999-12-31"
      : shiftDate(
          membershipBoundary(values.start, cycleType, cycleLength, 1),
          -1,
        );
  return { cycleType, cycleLength, end };
}

export function nextInvoiceNumber(workspace) {
  let sequence = Number(workspace.invoiceSequence) || 0;
  for (const invoice of workspace.Invoices) {
    const match = /^INV-Z(\d+)$/.exec(invoice.number || invoice.id || "");
    if (match) sequence = Math.max(sequence, Number(match[1]));
  }
  workspace.invoiceSequence = sequence + 1;
  return "INV-Z" + String(workspace.invoiceSequence).padStart(3, "0");
}

export function invoiceCandidates(
  workspace,
  { from = "", to, day = businessDate(), business = "", mode } = {},
) {
  const candidates = [];
  const periods = new Map();
  for (const invoice of workspace.Invoices) {
    if (invoice.voided) continue;
    const ranges = periods.get(invoice.subscription) || [];
    ranges.push(invoice);
    periods.set(invoice.subscription, ranges);
  }
  for (const sub of workspace.Subscriptions) {
    if (business && sub.business !== business) continue;
    if (mode && (sub.billingMode || "Manual") !== mode) continue;
    const lastActive =
      sub.deactivationDate && sub.deactivationDate < sub.end
        ? sub.deactivationDate
        : sub.end;
    if (
      sub.transferClosed ||
      (sub.status === "Deactivated" && !sub.deactivationDate)
    )
      continue;
    if (
      !validDate(sub.start) ||
      !validDate(lastActive) ||
      sub.start > lastActive ||
      cents(sub.amount) <= 0 ||
      !Number.isSafeInteger(cents(sub.amount))
    )
      continue;
    const limit = [day, to || day, lastActive].sort()[0];
    if (sub.start > limit) continue;
    const hasInvoice = (start, end) =>
      (periods.get(sub.id) || []).some(
        (invoice) => invoice.start <= end && invoice.end >= start,
      );
    if (sub.cycleType && sub.cycleType !== "Calendar Monthly") {
      const config = membershipConfig(sub);
      for (let index = 0; index < 100000; index++) {
        const start = membershipBoundary(
          sub.start,
          config.cycleType,
          config.cycleLength,
          index,
        );
        if (start > limit) break;
        const end = shiftDate(
          membershipBoundary(
            sub.start,
            config.cycleType,
            config.cycleLength,
            index + 1,
          ),
          -1,
        );
        if (end > lastActive) break;
        if (end >= from && !hasInvoice(start, end))
          candidates.push({ sub, start, end, amount: cents(sub.amount) / 100 });
      }
      continue;
    }
    const firstDate = from > sub.start ? from : sub.start;
    for (let month = firstDate.slice(0, 7) + "-01"; month <= limit;) {
      const last = monthEnd(month);
      const start = sub.start > month ? sub.start : month;
      const end = lastActive < last ? lastActive : last;
      if (
        start <= end &&
        end >= from &&
        start <= limit &&
        !hasInvoice(start, end)
      ) {
        const days = 1 + (Date.parse(end) - Date.parse(start)) / 86400000;
        const charge =
          Math.round((cents(sub.amount) * days) / Number(last.slice(-2))) / 100;
        if (charge > 0) candidates.push({ sub, start, end, amount: charge });
      }
      month = shiftDate(last, 1);
    }
  }
  return candidates.sort(
    (a, b) =>
      a.start.localeCompare(b.start) || a.sub.id.localeCompare(b.sub.id),
  );
}

export function allocateAdvance(workspace, invoice, day, newId) {
  let due = cents(invoice.amount) - cents(invoicePaid(workspace, invoice.id));
  const credits = workspace.Payments.filter(
    (payment) =>
      payment.advance === true &&
      !payment.invoice &&
      payment.customer === invoice.customer &&
      payment.business === invoice.business &&
      payment.date <= day &&
      (payment.advanceAfter || payment.date) < invoice.start,
  ).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const credit of credits) {
    const available = cents(credit.amount);
    const use = Math.min(available, due);
    if (use <= 0) break;
    workspace.Payments.push({
      ...credit,
      id: newId(),
      invoice: invoice.id,
      advance: false,
      amount: use / 100,
      advanceSource: credit.id,
      adjustedAt: day,
    });
    credit.amount = (available - use) / 100;
    due -= use;
  }
  workspace.Payments = workspace.Payments.filter(
    (payment) =>
      !(payment.advance === true && !payment.invoice && payment.amount === 0),
  );
}

export function createInvoices(workspace, candidates, day, newId, mode) {
  return candidates.map((candidate) => {
    const invoice = {
      id: "INV-" + newId(),
      number: nextInvoiceNumber(workspace),
      subscription: candidate.sub.id,
      customer: candidate.sub.customer,
      business: candidate.sub.business,
      package: candidate.sub.package,
      start: candidate.start,
      end: candidate.end,
      date: day,
      amount: candidate.amount,
      billingMode: mode,
    };
    workspace.Invoices.push(invoice);
    allocateAdvance(workspace, invoice, day, newId);
    return invoice;
  });
}

export function recordReceipt(
  workspace,
  invoice,
  values,
  actor,
  newId,
  day = businessDate(),
) {
  const received = cents(amount(values.amount));
  const due = cents(invoice.amount) - cents(invoicePaid(workspace, invoice.id));
  requireValue(
    !invoice.voided &&
      due > 0 &&
      validDate(values.date) &&
      values.date <= day &&
      PAYMENT_MODES.includes(values.mode),
    "Enter a valid date, payment mode, and outstanding invoice",
  );
  const receiptId = newId();
  const base = {
    date: values.date,
    mode: values.mode,
    reference: text(values.reference),
    remarks: text(values.remarks),
    customer: invoice.customer,
    business: invoice.business,
    markedBy: actor,
    receiptId,
  };
  const applied = Math.min(received, due);
  workspace.Payments.push({
    ...base,
    id: newId(),
    invoice: invoice.id,
    amount: applied / 100,
  });
  if (received > applied) {
    workspace.Payments.push({
      ...base,
      id: newId(),
      invoice: null,
      advance: true,
      advanceAfter: invoice.end,
      amount: (received - applied) / 100,
    });
  }
  return receiptId;
}

export function normalizeExpense(
  workspace,
  business,
  values,
  actor,
  id,
  day = businessDate(),
) {
  const date = text(values.date);
  const category = text(values.category);
  const vendor = text(values.vendor);
  const billNumber = text(values.billNumber);
  requireValue(validDate(date) && date <= day, "Enter a valid expense date");
  requireValue(
    workspace.Businesses.some((row) => row.name === business && isActive(row)),
    "Choose an active business",
  );
  requireValue(category, "Enter the expense category");
  if (vendor) {
    requireValue(
      billNumber &&
        workspace.Vendors.some(
          (row) =>
            row.id === vendor && row.business === business && isActive(row),
        ),
      "Select a vendor and enter the bill number",
    );
    requireValue(
      !workspace.Expenses.some(
        (row) =>
          row.id !== id &&
          row.business === business &&
          row.vendor === vendor &&
          text(row.billNumber).toLowerCase() === billNumber.toLowerCase(),
      ),
      "That vendor bill already exists",
    );
  }
  requireValue(
    Array.isArray(values.items) &&
      values.items.length > 0 &&
      values.items.length <= 100,
    "Enter 1–100 expense items",
  );
  const items = values.items.map((item) => {
    const qty = Number(item.qty);
    const rate = amount(item.rate, "Enter a valid item rate", true);
    const name = text(item.name);
    const unit = text(item.unit);
    requireValue(
      name && unit && Number.isFinite(qty) && qty > 0,
      "Each item needs a name, unit, and positive quantity",
    );
    return {
      name,
      unit,
      qty,
      rate,
      amount: amount(qty * rate, "Invalid item total", true),
    };
  });
  const total = amount(
    items.reduce((sum, item) => sum + cents(item.amount), 0) / 100,
  );
  const paid = amount(values.paid || 0, "Invalid payment amount", true);
  const mode = text(values.mode);
  requireValue(
    paid <= total && (!paid || PAYMENT_MODES.includes(mode)),
    "Check the payment amount and mode",
  );
  return {
    id,
    business,
    date,
    category,
    vendor,
    billNumber,
    items,
    amount: total,
    description: items
      .map((item) => item.name + " " + item.qty + " " + item.unit)
      .join("; ")
      .slice(0, 500),
    type: vendor ? "Vendor" : "Direct",
    mode: paid === total ? mode : "Credit",
    remarks: text(values.remarks),
    proof: text(values.proof, 680000),
    createdBy: actor,
    vendorPayments: paid
      ? [{ amount: paid, date, mode, reference: text(values.reference) }]
      : [],
  };
}

export function settleExpense(expense, values, day = businessDate()) {
  const paid = amount(values.amount);
  requireValue(
    validDate(values.date) &&
      values.date <= day &&
      PAYMENT_MODES.includes(values.mode),
    "Enter a valid payment date and mode",
  );
  requireValue(
    cents(paid) <= cents(expense.amount) - cents(expensePaid(expense)),
    "Payment exceeds the outstanding balance",
  );
  expense.vendorPayments ??= [];
  expense.vendorPayments.push({
    amount: paid,
    date: values.date,
    mode: values.mode,
    reference: text(values.reference),
  });
  if (cents(expensePaid(expense)) === cents(expense.amount))
    expense.mode = values.mode;
}

export function normalizeSale(
  workspace,
  business,
  input,
  id,
  day = businessDate(),
) {
  const type = text(input.type);
  const reference = text(input.reference);
  requireValue(
    workspace.Businesses.some((row) => row.name === business && isActive(row)),
    "Choose an active business",
  );
  requireValue(
    ["Table Order", "Takeaway", "Cash Order"].includes(type) &&
      (type !== "Table Order" || reference),
    "Select the order type and enter the table number when required",
  );
  requireValue(
    Array.isArray(input.items) &&
      input.items.length &&
      input.items.length <= 100,
    "Add 1–100 items to the order",
  );
  const items = input.items.map((line) => {
    const item = workspace["Restaurant Menu"].find(
      (row) => row.id === line.id && row.business === business && isActive(row),
    );
    requireValue(item, "An item is no longer available");
    const qty = Number(line.qty);
    const price = amount(item.amount ?? item.price, "Invalid menu price", true);
    const discount = amount(line.discount || 0, "Invalid item discount", true);
    requireValue(
      Number.isInteger(qty) &&
        qty > 0 &&
        qty <= 10000 &&
        cents(discount) <= cents(price) * qty,
      "Check item quantity and discount",
    );
    return {
      id: item.id,
      name: item.name,
      unit: item.unit || "",
      qty,
      discount,
      price,
    };
  });
  const gross = items.reduce(
    (sum, item) => sum + cents(item.price) * item.qty,
    0,
  );
  const discount = items.reduce(
    (sum, item) => sum + cents(item.discount),
    cents(amount(input.orderDiscount || 0, "Invalid order discount", true)),
  );
  requireValue(
    Number.isSafeInteger(gross) &&
      Number.isSafeInteger(discount) &&
      discount >= 0 &&
      discount <= gross,
    "Discount exceeds the sale total",
  );
  const status = input.status;
  requireValue(
    ["Paid", "Pending"].includes(status) &&
      (status !== "Paid" || PAYMENT_MODES.includes(input.mode)),
    "Choose a payment status and method",
  );
  return {
    id,
    business,
    type,
    reference,
    items,
    date: day,
    status,
    mode: status === "Paid" ? input.mode : "",
    paidDate: status === "Paid" ? day : "",
    amount: (gross - discount) / 100,
    gross: gross / 100,
    discount: discount / 100,
    remarks: text(input.remarks),
  };
}

export function settleSale(sale, values, day = businessDate()) {
  if (sale.status !== "Pending")
    throw new AppError("Only pending sales can be settled", 409);
  requireValue(
    validDate(values.date) && values.date >= sale.date && values.date <= day,
    "Payment date must be between the sale date and today",
  );
  requireValue(PAYMENT_MODES.includes(values.mode), "Choose a payment method");
  Object.assign(sale, {
    status: "Paid",
    mode: values.mode,
    paidDate: values.date,
    paymentReference: text(values.reference),
    paymentRemarks: text(values.remarks),
  });
}
