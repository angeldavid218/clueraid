import type { Metadata } from "next";
import { Inter, Space_Grotesk } from "next/font/google";
import { AppFooter } from "@/components/layout/AppFooter";
import { AppHeader } from "@/components/layout/AppHeader";
import { MotionProvider } from "@/components/motion/MotionProvider";
import { NetworkBanner } from "@/components/solana/NetworkBanner";
import { SolanaProviders } from "@/components/solana/SolanaProviders";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-space-grotesk",
});

export const metadata: Metadata = {
  title: {
    default: "ClueRaid — Crack the Clues. Claim the Prize.",
    template: "%s · ClueRaid",
  },
  description:
    "ClueRaid is a competitive puzzle raid on Solana Devnet. Creators lock a prize, players race the clues, and confidential guesses stay off the public chain.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      data-theme="clueraid"
      className={`${inter.variable} ${spaceGrotesk.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col bg-base-100 text-base-content">
        <SolanaProviders>
          <MotionProvider>
            <div className="vault-glow surface-grid flex min-h-full flex-1 flex-col">
              <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-content"
              >
                Skip to content
              </a>
              <AppHeader />
              <NetworkBanner />
              <main id="main-content" className="flex-1" tabIndex={-1}>
                {children}
              </main>
              <AppFooter />
            </div>
          </MotionProvider>
        </SolanaProviders>
      </body>
    </html>
  );
}
