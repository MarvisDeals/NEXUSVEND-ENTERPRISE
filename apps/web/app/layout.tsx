import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "NexusVend",
  description: "NexusVend Enterprise"
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}