export const navigation = {
  Workspace: [
    ["Dashboard", "grid"],
    ["New Entry", "plus"],
    ["Pending Action", "clock"],
    ["Tenants", "users"],
    ["Subscriptions", "repeat"],
    ["Vendors", "bag"],
  ],
  Finance: [
    ["Invoices", "invoice"],
    ["Pending Payments", "clock"],
    ["Received Payments", "check"],
    ["Expenses", "receipt"],
    ["Customer Ledger", "book"],
    ["Change Approval", "check"],
    ["Deactivation", "minus"],
    ["Reports", "chart"],
  ],
  "Restaurant POS": [
    ["Daily Sales", "register", "POS Daily Sales"],
    ["Menu", "book", "POS Menu"],
    ["POS Expenses", "receipt", "POS Expenses"],
  ],
  Settings: [
    ["Profile", "users"],
    ["Staff Management", "shield"],
    ["Master Management", "grid"],
    ["Invoice Settings", "invoice"],
    ["Accounting", "chart"],
    ["Billing", "repeat"],
    ["Archived Tenants", "box"],
    ["History", "clock"],
    ["Backups", "box"],
    ["Account Update", "users"],
    ["Login & Security", "shield"],
    ["Access", "shield"],
  ],
};

const paths = {
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  plus: "M12 5v14M5 12h14",
  clock: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18",
  users:
    "M16 21H3v-2a4 4 0 0 1 4-4h5a4 4 0 0 1 4 4zm3-6a4 4 0 0 1 2 4v2M9.5 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8M17 3a4 4 0 0 1 0 8",
  repeat:
    "M3 9a4 4 0 0 1 4-4h13l-3-3m3 3-3 3M21 15a4 4 0 0 1-4 4H4l3-3m-3 3 3 3",
  bag: "M4 8h16l1 13H3zm4 0V6a4 4 0 0 1 8 0v2",
  invoice: "M5 3h9l5 5v13H5zm9 0v5h5M8 12h8m-8 4h8",
  check: "M4 12l5 5L20 6",
  receipt: "M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zm3 7h8m-8 4h8",
  book: "M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3zm9 2v15",
  minus: "M5 12h14",
  chart: "M4 3v17h17M8 16v-4m5 4V8m5 8V5",
  register: "M4 10h16l2 10H2zm1 5h14M8 10V4h8v6",
  shield: "M12 3l8 4v5c0 5-4 7-8 9-4-2-8-4-8-9V7zm-3 9 2 2 4-4",
  box: "M3 7l9-4 9 4v10l-9 4-9-4zm0 0 9 4 9-4m-9 4v10",
};

export function icon(name, size = 18) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(ns, "path");
  line.setAttribute("d", paths[name] || paths.grid);
  svg.append(line);
  return svg;
}

export function navigationId(name) {
  return name.toLowerCase().replace(/ & /g, "-").replace(/\s+/g, "-");
}
