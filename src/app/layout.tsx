import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://sistema.preciosaldia.com"),
  alternates: {
    canonical: "/",
  },
  title: "Precios al Día · Actualizado donde vayas — Caja e Inventario para Venezuela",
  description:
    "Vende rápido usando solo tu router aunque se caiga el internet. Cobra en dólares, bolívares (tasa BCV automática) y pesos, carga facturas con foto IA y controla tu negocio desde el celular.",
  keywords: [
    "Precios al Día",
    "Sistema de caja Venezuela",
    "Punto de venta Venezuela",
    "Inventario sin internet",
    "Tasa BCV automática",
    "Control de bodega",
    "Caja Android Venezuela",
  ],
  authors: [{ name: "Precios al Día" }],
  icons: {
    icon: "/favicon.ico",
  },
  openGraph: {
    title: "Precios al Día · Actualizado donde vayas",
    description:
      "Sistema de caja e inventario para Venezuela. Vende aunque se caiga el internet, cobra en USD/Bs (BCV)/COP, carga facturas con foto IA y recibe alertas en tu celular.",
    url: "https://sistema.preciosaldia.com/",
    siteName: "Precios al Día",
    images: [
      {
        url: "https://sistema.preciosaldia.com/logo-pagina.webp",
        width: 1200,
        height: 630,
        alt: "Precios al Día — Actualizado donde vayas",
      },
    ],
    locale: "es_VE",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Precios al Día · Actualizado donde vayas",
    description:
      "Sistema de caja e inventario en Venezuela. Varias cajas por tu router aunque se caiga el internet, tasa BCV automática, 1.266 fotos y control desde tu celular.",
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
      <body className="antialiased bg-background text-foreground">
        {children}
      </body>
    </html>
  );
}
