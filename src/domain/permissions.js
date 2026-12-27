const VIEW = ["none", "view"];
const ADD = ["none", "view", "add", "full"];
const EDIT = ["none", "view", "edit", "full"];
const ALL = ["none", "view", "add", "edit", "full"];

export const PERMISSIONS = Object.freeze({
  Dashboard: VIEW,
  "New Entry": ADD,
  "Pending Action": ALL,
  Tenants: ALL,
  Subscriptions: VIEW,
  Vendors: VIEW,
  Invoices: VIEW,
  "Pending Payments": ADD,
  "Received Payments": VIEW,
  "Customer Ledger": VIEW,
  Deactivation: EDIT,
  Expenses: ALL,
  "POS Daily Sales": ALL,
  "POS Menu": VIEW,
  "POS Expenses": ALL,
  Reports: VIEW,
  "Change Approval": VIEW,
});

export const PERMISSION_LABELS = {
  none: "No access",
  view: "View",
  add: "Create",
  edit: "Edit / settle",
  full: "Full access",
};

export function can(plan, business, module, action = "view") {
  if (
    !Object.hasOwn(PERMISSIONS, module) ||
    !Object.hasOwn(plan || {}, business)
  )
    return false;
  const access = plan[business]?.[module];
  if (!PERMISSIONS[module].includes(access) || access === "none") return false;
  return action === "view" || access === "full" || access === action;
}

export function permittedBusinesses(
  plan,
  module,
  business = "",
  action = "view",
) {
  return Object.keys(plan || {}).filter(
    (name) =>
      (!business || business === name) && can(plan, name, module, action),
  );
}
