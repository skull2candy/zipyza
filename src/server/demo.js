import {
  businessDate,
  normalizeWorkspace,
  shiftDate,
} from "../domain/model.js";

export const demoPlan = {
  "Harbor House": {
    Dashboard: "view",
    "New Entry": "add",
    "Pending Action": "full",
    Tenants: "full",
    Subscriptions: "view",
    Invoices: "view",
    "Pending Payments": "add",
    "Received Payments": "view",
    "Customer Ledger": "view",
    Expenses: "full",
    Vendors: "view",
    Deactivation: "edit",
    Reports: "view",
  },
  "Tamarind Kitchen": {
    Dashboard: "view",
    "POS Daily Sales": "full",
    "POS Menu": "view",
    "POS Expenses": "add",
    Reports: "view",
  },
};

export function demoWorkspace(day = businessDate()) {
  const month = day.slice(0, 7) + "-01";
  const lastPeriod = shiftDate(month, -1);
  const previousMonth = lastPeriod.slice(0, 7) + "-01";
  const date = (offset) => shiftDate(day, offset);
  const businesses = [
    {
      id: "business-harbor",
      name: "Harbor House",
      category: "Accommodation",
      region: "Mumbai",
      status: "Active",
    },
    {
      id: "business-tamarind",
      name: "Tamarind Kitchen",
      category: "Restaurant",
      region: "Mumbai",
      status: "Active",
    },
    {
      id: "business-onyx",
      name: "Onyx Fitness",
      category: "Fitness",
      region: "Mumbai",
      status: "Active",
    },
  ];
  const customers = [
    ["ZPY000001", "Ananya Mehta", "201", "Harbor House"],
    ["ZPY000002", "Rahul Shah", "108", "Harbor House"],
    ["ZPY000003", "Diya Kulkarni", "305", "Harbor House"],
    ["ZPY000004", "Kabir Desai", "202", "Harbor House"],
    ["ZPY000005", "Ishaan Bose", "—", "Onyx Fitness"],
    ["ZPY000006", "Tara Nair", "—", "Onyx Fitness"],
  ].map(([id, name, room, business], index) => ({
    id,
    name,
    room,
    business,
    createdAt: date(-35 + index),
    type: room === "—" ? "Outside Customer" : "Tenant",
    property: business === "Harbor House" ? "Harbor House — Main" : "",
    phone: "000000000" + (index + 1),
  }));
  const fees = [12500, 11800, 10200, 12500, 4500, 4500];
  const subscriptions = customers.map((customer, index) => ({
    id: "sub-" + (index + 1),
    customer: customer.id,
    business: customer.business,
    package: index < 4 ? "Monthly stay" : "Studio membership",
    amount: fees[index],
    start: previousMonth,
    end: shiftDate(day, 60),
    status: "Active",
    billingMode: "Manual",
    cycleType: "Calendar Monthly",
    renewal: "No",
  }));
  const invoices = [0, 1, 2, 3, 4, 5].map((index) => {
    const sub = subscriptions[index];
    return {
      id: "inv-demo-" + (index + 1),
      number: "INV-Z00" + (index + 1),
      customer: sub.customer,
      subscription: sub.id,
      business: sub.business,
      package: sub.package,
      start: month,
      end: shiftDate(month, 27),
      date: date(-index),
      dueDate: date(7),
      amount: sub.amount,
      billingMode: "Manual",
    };
  });
  const receipt = (index, invoiceIndex, amount, when) => ({
    id: "payment-" + index,
    receiptId: "RCPT-DEMO-" + index,
    invoice: invoices[invoiceIndex].id,
    customer: invoices[invoiceIndex].customer,
    business: invoices[invoiceIndex].business,
    amount,
    date: date(when),
    mode: "UPI",
    markedBy: "Maya Rao",
  });
  return normalizeWorkspace({
    Businesses: businesses,
    Customers: customers,
    Properties: [
      {
        id: "property-harbor",
        name: "Harbor House — Main",
        business: "Harbor House",
        category: "Residential",
        status: "Active",
      },
    ],
    Packages: [
      {
        id: "package-harbor",
        name: "Monthly stay",
        business: "Harbor House",
        amount: 12500,
        days: 30,
        services: "Room and utilities",
        category: "Accommodation",
        status: "Active",
      },
      {
        id: "package-onyx",
        name: "Studio membership",
        business: "Onyx Fitness",
        amount: 4500,
        days: 30,
        services: "Gym and classes",
        category: "Fitness",
        status: "Active",
      },
    ],
    Subscriptions: subscriptions,
    Invoices: invoices,
    Payments: [
      receipt(1, 0, 12500, -1),
      receipt(2, 1, 7000, -4),
      receipt(3, 3, 12500, -8),
      receipt(4, 4, 4500, -12),
    ],
    Vendors: [
      {
        id: "vendor-harbor",
        name: "Harbor Facilities",
        business: "Harbor House",
        category: "Maintenance",
        status: "Active",
      },
      {
        id: "vendor-spice",
        name: "Market Pantry",
        business: "Tamarind Kitchen",
        category: "Supplies",
        status: "Active",
      },
    ],
    Expenses: [
      {
        id: "expense-demo-1",
        business: "Harbor House",
        category: "Maintenance",
        date: date(-4),
        vendor: "vendor-harbor",
        billNumber: "HF-0081",
        description: "Monthly maintenance",
        amount: 6800,
        mode: "Credit",
        vendorPayments: [{ amount: 4000, date: date(-3), mode: "UPI" }],
        items: [
          {
            name: "Monthly maintenance",
            qty: 1,
            unit: "Visit",
            rate: 6800,
            amount: 6800,
          },
        ],
      },
      {
        id: "expense-demo-2",
        business: "Tamarind Kitchen",
        category: "Ingredients",
        date: date(-2),
        vendor: "vendor-spice",
        billNumber: "MP-032",
        description: "Kitchen supplies",
        amount: 2750,
        mode: "Cash",
        vendorPayments: [{ amount: 2750, date: date(-2), mode: "Cash" }],
        items: [
          {
            name: "Fresh ingredients",
            qty: 5,
            unit: "Kg",
            rate: 550,
            amount: 2750,
          },
        ],
      },
    ],
    "Restaurant Menu": [
      ["Chai", "Drinks", 70],
      ["Filter Coffee", "Drinks", 110],
      ["Paneer Bowl", "Lunch", 340],
      ["Masala Dosa", "Lunch", 210],
      ["Lime Soda", "Drinks", 95],
    ].map(([name, category, amount], index) => ({
      id: "menu-" + (index + 1),
      name,
      category,
      amount,
      business: "Tamarind Kitchen",
      unit: "Serving",
      status: "Active",
    })),
    "Daily Sales": [
      {
        id: "sale-demo-1",
        date: date(-8),
        paidDate: date(-8),
        business: "Tamarind Kitchen",
        amount: 1420,
        status: "Paid",
        mode: "UPI",
        type: "Table Order",
        reference: "T8",
        items: [
          {
            id: "menu-3",
            name: "Paneer Bowl",
            qty: 4,
            price: 340,
            discount: 0,
          },
        ],
      },
      {
        id: "sale-demo-2",
        date: date(-3),
        paidDate: date(-3),
        business: "Tamarind Kitchen",
        amount: 2210,
        status: "Paid",
        mode: "Cash",
        type: "Takeaway",
        reference: "A035",
        items: [
          {
            id: "menu-3",
            name: "Paneer Bowl",
            qty: 7,
            price: 340,
            discount: 170,
          },
        ],
      },
      {
        id: "sale-demo-3",
        date: day,
        business: "Tamarind Kitchen",
        amount: 420,
        status: "Pending",
        mode: "",
        type: "Table Order",
        reference: "T4",
        items: [
          {
            id: "menu-4",
            name: "Masala Dosa",
            qty: 2,
            price: 210,
            discount: 0,
          },
        ],
      },
    ],
    "Pending Entries": [
      {
        id: "entry-demo-1",
        entrySourceId: "entry-demo-1",
        type: "Tenant",
        name: "Neha Verma",
        business: "Harbor House",
        phone: "0000000099",
        room: "104",
        property: "Harbor House — Main",
        customerType: "Tenant",
        status: "Configuration Pending",
        createdBy: "Arjun Patel",
        createdAt: day,
      },
    ],
    "Change Requests": [
      {
        id: "request-demo-1",
        type: "Payment Verification",
        record: invoices[1].id,
        customer: customers[1].id,
        name: customers[1].name,
        business: customers[1].business,
        status: "Pending",
        date: day,
        requestedBy: "Arjun Patel",
        remarks: "Settlement reference received.",
        config: {
          amount: 2500,
          date: day,
          mode: "UPI",
          reference: "DEMO-2500",
        },
      },
    ],
    customerSequence: 6,
    invoiceSequence: 6,
  });
}
