import "./globals.css";

export const metadata = {
  title: "Zipyza | Business Workspace",
  description:
    "Manage tenants, subscriptions, accounts, and sales across your businesses.",
  icons: { icon: "/zipyza-symbol.webp" },
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
