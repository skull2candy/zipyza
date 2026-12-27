import {
  businessDate,
  expensePaid,
  invoicePaid,
  money,
  shiftDate,
} from "../domain/model.js";
import { icon } from "./navigation.js";

const total = (rows) =>
  rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
const pretty = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const prettyDate = (value) => pretty.format(new Date(value));

function block(el, tag, className, text) {
  const item = el(tag, text);
  item.className = className;
  return item;
}

export function statusPill(el, text) {
  return block(el, "span", "status-pill " + String(text).toLowerCase(), text);
}

function metrics(el, entries) {
  const group = block(el, "div", "metrics");
  for (const [name, value, caption, symbol, tone = ""] of entries) {
    const card = block(el, "article", "metric surface");
    const gfx = block(el, "span", "metric-icon " + tone);
    gfx.append(icon(symbol));
    card.append(
      block(el, "div", "metric-label", name),
      block(el, "strong", "metric-value", money(value)),
      gfx,
    );
    if (caption) card.append(el("small", caption));
    group.append(card);
  }
  return group;
}

export function renderOverview(
  root,
  { el, btn, table, data, scope, navigate, viewInvoice },
  period = "This month",
) {
  root.replaceChildren();
  root.className = "work overview";
  const day = businessDate();
  const month = day.slice(0, 7) + "-01";
  const previousEnd = shiftDate(month, -1);
  const ranges = {
    "This month": [month, day],
    "Last month": [previousEnd.slice(0, 7) + "-01", previousEnd],
    "Last 30 days": [shiftDate(day, -29), day],
    "All dates": ["", day],
  };
  const [from, to] = ranges[period];
  const invoices = data.Invoices.filter(
    (row) => !row.voided && (!scope || row.business === scope),
  );
  const invoiceIds = new Set(invoices.map((row) => row.id));
  const receipts = data.Payments.filter(
    (row) => !scope || row.business === scope || invoiceIds.has(row.invoice),
  );
  const sales = data["Daily Sales"].filter(
    (row) => !scope || row.business === scope,
  );
  const expenses = data.Expenses.filter(
    (row) => !scope || row.business === scope,
  );
  const inPeriod = (date) => !!date && date >= from && date <= to;
  const recentBills = invoices.filter(
    (row) => row.start <= to && row.end >= from,
  );
  const currentReceipts = receipts.filter((row) => inPeriod(row.date));
  const salesPaid = sales.filter((row) => row.status === "Paid");
  const cash =
    total(currentReceipts) +
    total(salesPaid.filter((row) => inPeriod(row.paidDate || row.date)));
  const due = invoices.reduce(
    (sum, row) =>
      sum + Math.max(0, Number(row.amount) - invoicePaid(data, row.id)),
    0,
  );
  const expensePeriod = expenses.filter((row) => inPeriod(row.date));
  const pending = data["Pending Entries"].filter(
    (row) => !scope || (row.config?.business || row.business) === scope,
  );
  const approvals = data["Change Requests"].filter(
    (row) => row.status === "Pending" && (!scope || row.business === scope),
  );
  const awaitingActivation = pending.filter(
    (row) => row.status === "Awaiting Approval",
  ).length;
  const openSales = sales.filter((row) => row.status === "Pending");
  const heading = block(el, "div", "topline");
  const intro = el("div");
  intro.append(
    el("h2", "Dashboard"),
    el(
      "p",
      (scope || "All businesses") +
        " · " +
        (from ? prettyDate(from) + " – " + prettyDate(to) : "All dates"),
    ),
  );
  const actions = block(el, "div", "dashboard-actions");
  const choose = el("select");
  choose.setAttribute("aria-label", "Dashboard date range");
  choose.append(
    ...Object.keys(ranges).map((value) => new Option(value, value)),
  );
  choose.value = period;
  choose.onchange = () =>
    renderOverview(
      root,
      { el, btn, table, data, scope, navigate, viewInvoice },
      choose.value,
    );
  actions.append(
    choose,
    btn("+ New entry", () => navigate("New Entry"), true),
  );
  heading.append(intro, actions);
  root.append(
    heading,
    metrics(el, [
      [
        "Invoiced",
        total(recentBills),
        recentBills.length + " invoices in range",
        "invoice",
      ],
      [
        "Cash collected",
        cash,
        "Receipts and paid POS in range",
        "check",
        "tone-green",
      ],
      [
        "Outstanding",
        due + total(openSales),
        "Open invoices and POS bills",
        "clock",
        "tone-amber",
      ],
      [
        "Expenses",
        total(expensePeriod),
        money(expensePeriod.reduce((sum, row) => sum + expensePaid(row), 0)) +
          " paid against these expenses",
        "receipt",
        "tone-red",
      ],
    ]),
  );
  const grid = block(el, "div", "overview-grid");
  const activity = block(el, "section", "surface");
  const activityHead = block(el, "header", "block-head");
  const activityTitle = el("div");
  activityTitle.append(el("h3", "Collections"), el("p", "Last six weeks"));
  const legend = block(el, "div", "chart-key");
  legend.append(el("span", "Receipts"), el("span", "POS"));
  activityHead.append(activityTitle, legend);
  const result = Array.from({ length: 6 }, (_, i) => {
    const end = shiftDate(day, -7 * (5 - i));
    const start = shiftDate(end, -6);
    const between = (date) => date >= start && date <= end;
    return {
      start,
      receipt: total(receipts.filter((row) => between(row.date))),
      sale: total(salesPaid.filter((row) => between(row.paidDate || row.date))),
    };
  });
  const max = Math.max(
    1000,
    Math.ceil(
      Math.max(...result.flatMap((row) => [row.receipt, row.sale])) / 1000,
    ) * 1000,
  );
  const chart = block(el, "div", "chart");
  chart.setAttribute("role", "img");
  chart.setAttribute(
    "aria-label",
    result
      .map(
        (row) =>
          prettyDate(row.start) +
          ": receipts " +
          money(row.receipt) +
          ", POS " +
          money(row.sale),
      )
      .join(". "),
  );
  const axis = block(el, "div", "chart-axis");
  axis.append(
    ...[max, (max * 2) / 3, max / 3, 0].map((value) =>
      el("span", value ? "₹" + Math.round(value / 1000) + "k" : "₹0"),
    ),
  );
  const bars = block(el, "div", "chart-bars");
  const labels = block(el, "div", "chart-labels");
  for (const row of result) {
    const group = block(el, "div", "chart-group");
    for (const [key, style] of [
      ["receipt", ""],
      ["sale", " sales"],
    ]) {
      const bar = block(el, "span", "chart-bar" + style);
      bar.style.setProperty("--bar-height", (row[key] / max) * 100 + "%");
      bar.title = prettyDate(row.start) + " · " + money(row[key]);
      group.append(bar);
    }
    bars.append(group);
    labels.append(el("span", prettyDate(row.start)));
  }
  chart.append(axis, bars, labels);
  activity.append(activityHead, chart);
  const attention = block(el, "section", "surface");
  attention.append(el("h3", "Needs attention"));
  const actionList = block(el, "div", "attention");
  for (const [name, count, caption, route, symbol, color] of [
    [
      "Pending entries",
      pending.length,
      "Tenant and master records",
      "Pending Action",
      "users",
      "",
    ],
    [
      "Approvals",
      approvals.length + awaitingActivation,
      "Items awaiting a decision",
      "Change Approval",
      "check",
      "tone-amber",
    ],
    [
      "Pending POS bills",
      openSales.length,
      money(total(openSales)) + " to collect",
      "Daily Sales",
      "register",
      "tone-green",
    ],
  ]) {
    const item = btn("", () => navigate(route));
    const art = block(el, "span", "attention-icon " + color);
    art.append(icon(symbol, 15));
    const label = el("span");
    label.append(el("strong", name), el("small", caption));
    item.append(art, label, el("strong", String(count)));
    actionList.append(item);
  }
  attention.append(actionList);
  grid.append(activity, attention);
  root.append(grid);
  const latest = block(el, "section", "surface");
  const rowTitle = block(el, "div", "block-head");
  rowTitle.append(
    el("h3", "Recent invoices"),
    btn("View all", () => navigate("Invoices")),
  );
  latest.append(rowTitle);
  const byCustomer = new Map(data.Customers.map((row) => [row.id, row.name]));
  table(
    latest,
    ["Invoice", "Tenant", "Business", "Amount", "Status", "Details"],
    invoices
      .slice()
      .sort(
        (a, b) =>
          (b.date || b.start).localeCompare(a.date || a.start) ||
          String(b.number).localeCompare(String(a.number)),
      )
      .slice(0, 5)
      .map((row) => {
        const paid = invoicePaid(data, row.id);
        const status =
          paid >= Number(row.amount) ? "Paid" : paid ? "Partial" : "Unpaid";
        return [
          row.number || row.id,
          byCustomer.get(row.customer) || row.customer,
          row.business,
          money(row.amount),
          statusPill(el, status),
          btn("View", () => viewInvoice(row)),
        ];
      }),
  );
  root.append(latest);
}

export function renderStaffOverview(
  root,
  { el, btn, values, scope, navigate, modules },
) {
  root.replaceChildren();
  root.className = "work overview";
  const heading = block(el, "div", "topline");
  const title = el("div");
  title.append(el("h2", "Dashboard"), el("p", scope || "Assigned businesses"));
  heading.append(title);
  if (modules.includes("New Entry"))
    heading.append(btn("+ New entry", () => navigate("New Entry"), true));
  root.append(
    heading,
    metrics(el, [
      ["Invoiced", values.Invoiced, "", "invoice"],
      ["Cash collected", values.Collection, "", "check", "tone-green"],
      ["Outstanding", values.Outstanding, "", "clock", "tone-amber"],
      ["Expenses", values.Expenses, "", "receipt", "tone-red"],
    ]),
  );
  const summary = block(el, "div", "summary");
  for (const key of [
    "POS sales",
    "Advance Payment (unadjusted)",
    "Cash receipts less paid expenses",
  ]) {
    const card = el("div");
    card.append(el("small", key), el("h3", money(values[key])));
    summary.append(card);
  }
  root.append(summary);
}
