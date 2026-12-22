"use client";

import { motion } from "motion/react";
import { Lock, Shield } from "lucide-react";

export function VaultHeroVisual() {
  return (
    <motion.div
      className="relative mx-auto aspect-square w-full max-w-md"
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.35, ease: "easeOut" }}
      aria-hidden="true"
    >
      <div className="absolute inset-0 rounded-full border border-primary/15" />
      <div className="absolute inset-6 rounded-full border border-base-300" />
      <div className="absolute inset-12 rounded-full border border-secondary/20" />
      <div className="absolute inset-[4.5rem] rounded-full bg-base-200 shadow-[var(--clueraid-shadow-vault)]" />
      <div className="absolute inset-[5.6rem] flex flex-col items-center justify-center rounded-full border border-primary/25 bg-[radial-gradient(circle_at_50%_30%,rgb(0_229_168_/_0.12),transparent_55%)]">
        <Lock className="size-10 text-primary" />
        <p className="mt-3 font-display text-sm tracking-[0.22em] text-muted uppercase">
          Genesis Vault
        </p>
        <p className="mt-2 font-display text-2xl text-secondary">2,500 USDC</p>
        <p className="mt-1 text-[11px] tracking-wide text-muted uppercase">
          Simulated test tokens
        </p>
      </div>
      <div className="absolute top-8 right-8 flex items-center gap-2 rounded-full border border-base-300 bg-base-200/90 px-3 py-1 text-xs text-muted">
        <Shield className="size-3.5 text-primary" />
        Sealed session
      </div>
      <div className="absolute bottom-10 left-6 rounded-md border border-base-300 bg-base-300/80 px-2 py-1 font-mono text-[10px] tracking-widest text-muted">
        LOCK · 01
      </div>
    </motion.div>
  );
}
