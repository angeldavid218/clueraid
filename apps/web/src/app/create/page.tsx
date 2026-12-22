import type { Metadata } from "next";
import Link from "next/link";
import { MockDataBanner } from "@/components/ui/MockDataBanner";
import { CreateChallengeWizard } from "@/features/create/CreateChallengeWizard";

export const metadata: Metadata = {
  title: "Create Challenge",
  description:
    "Create a Devnet ClueRaid challenge, fund the vault, and privately seal the answer.",
};

export default function CreateChallengePage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <p className="text-xs tracking-[0.2em] text-primary uppercase">Creator</p>
      <h1 className="mt-3 font-display text-4xl tracking-tight">Create a challenge</h1>
      <p className="mt-3 max-w-2xl text-muted">
        Walk through the four-step creator. The public fields fund a Devnet
        vault. The secret answer is sealed only through the MagicBlock TEE. Read the{" "}
        <Link href="/create/rules" className="text-primary hover:underline">
          creator rules
        </Link>{" "}
        before you start.
      </p>
      <div className="mt-5">
        <MockDataBanner message="Creation uses the verified M10 program. Funding is an L1 transaction. Permission and seal transactions go to the TEE. If sealing fails after funding, retry the seal without creating a second challenge." />
      </div>
      <div className="mt-6">
        <CreateChallengeWizard />
      </div>
    </div>
  );
}
