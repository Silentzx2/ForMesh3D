import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import { Providers } from "@/components/Providers";
import "./style.css";
import "./effect.css";
import "./animation.css";

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-ui',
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

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  minimumScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className={`dark scroll-smooth ${jakarta.variable} ${jetbrainsMono.variable}`} data-scroll-behavior="smooth">
      <body
        className={`font-sans antialiased bg-background text-foreground relative overflow-x-hidden`}
      >
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
