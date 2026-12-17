import type { Metadata } from "next";
import { Work_Sans, Instrument_Serif } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";

const workSans = Work_Sans({
  variable: "--font-work-sans",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
});

const instrumentSerif = Instrument_Serif({
  variable: "--font-instrument-serif",
  subsets: ["latin"],
  weight: ["400"],
  style: ["normal", "italic"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://sistema.preciosaldia.com"),
  alternates: {
    canonical: "/",
  },
  title: "Precios al Día · Sistema POS e Inventario Sin Internet para tu Negocio",
  description: "Precios al Día: Sistema Punto de Venta (POS) e inventario offline-first para comercios en Venezuela. Red local LAN multicaja, tasa BCV automática, USD/Bs/COP y control desde tu celular.",
  keywords: ["Precios al Día", "POS Venezuela", "Punto de Venta", "Sistema de Inventario", "Tasa BCV", "Inventario Offline", "Red Local LAN"],
  authors: [{ name: "Synaptica" }],
  icons: {
    icon: "/favicon.ico",
  },
  openGraph: {
    title: "Precios al Día · Sistema POS e Inventario Sin Internet",
    description: "Vende rápido con o sin internet en USD, Bolívares (BCV) y COP. Red local LAN para varias cajas, presentaciones multinivel, fiados y control desde tu celular.",
    url: "https://sistema.preciosaldia.com/",
    siteName: "Precios al Día",
    images: [
      {
        url: "https://sistema.preciosaldia.com/logo-pagina.webp",
        width: 1200,
        height: 630,
        alt: "Precios al Día POS",
      },
    ],
    locale: "es_VE",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Precios al Día · Sistema POS e Inventario Sin Internet",
    description: "Punto de venta offline-first en Venezuela. Varias cajas por WiFi LAN, tasa BCV automática, inventario con fotos y supervisión desde tu celular.",
    images: ["https://sistema.preciosaldia.com/logo-pagina.webp"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" suppressHydrationWarning>
      <body
        className={`${workSans.variable} ${instrumentSerif.variable} antialiased bg-background text-foreground`}
      >
        {children}
        <Toaster />
      </body>
    </html>
  );
}
