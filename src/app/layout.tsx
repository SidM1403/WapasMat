import type { Metadata } from "next";
import {
  Baloo_2,
  IBM_Plex_Mono,
  Mukta,
  Noto_Sans_Devanagari,
  Noto_Sans_Tamil,
} from "next/font/google";
import "./globals.css";

const baloo2 = Baloo_2({
  subsets: ["latin", "devanagari"],
  weight: ["600", "700"],
  variable: "--font-baloo-2",
});

const mukta = Mukta({
  subsets: ["latin", "devanagari"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-mukta",
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-ibm-plex-mono",
});

const notoDevanagari = Noto_Sans_Devanagari({
  subsets: ["devanagari"],
  weight: ["400", "500", "600"],
  variable: "--font-noto-devanagari",
});

const notoTamil = Noto_Sans_Tamil({
  subsets: ["tamil"],
  weight: ["400", "500", "600"],
  variable: "--font-noto-tamil",
});

export const metadata: Metadata = {
  title: "WapasMat — NDR Rescue Desk",
  description: "Every failed delivery gets a second knock.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${baloo2.variable} ${mukta.variable} ${ibmPlexMono.variable} ${notoDevanagari.variable} ${notoTamil.variable}`}
    >
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
