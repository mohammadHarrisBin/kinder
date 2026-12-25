import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Kinder - get liquidated, get half your penalty back",
  description:
    "Kinder is a friendly crypto liquidator. Register your Aave v3 or Morpho position, and if it gets liquidated, half of the penalty comes back to your wallet in the same transaction.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
