import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { Providers } from "@/components/Providers";
import "./globals.css";

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: "ForMesh 3D",
  description: "ForMesh 3D — AI-powered 3D generation and asset creation platform.",
  viewport: {
    width: 'device-width',
    initialScale: 1,
    minimumScale: 1,
    maximumScale: 1,
    userScalable: false,
  },
  openGraph: {
    title: "ForMesh 3D",
    description: "ForMesh 3D — AI-powered 3D generation and asset creation platform.",
  },
  keywords: [
    "AI 3D",
    "3D generation",
    "text to 3D",
    "image to 3D",
    "Blender",
    "Unreal Engine",
    "Unity",
    "Maya",
    "AI",
    "3D models",
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className={`dark scroll-smooth ${inter.variable} ${jetbrainsMono.variable}`} data-scroll-behavior="smooth">
      <body
        className={`font-sans antialiased bg-background text-foreground relative overflow-x-hidden`}
      >
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
