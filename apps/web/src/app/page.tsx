import { Suspense } from "react";
import { MockDataBanner } from "@/components/ui/MockDataBanner";
import { DiscoveryPreview } from "@/features/home/DiscoveryPreview";
import { FeaturedVault } from "@/features/home/FeaturedVault";
import { HeroSection } from "@/features/home/HeroSection";
import { HowItWorks } from "@/features/home/HowItWorks";
import { TrustSection } from "@/features/home/TrustSection";
import { ChallengeGridSkeleton } from "@/components/challenge/ChallengeCardSkeleton";
import { mockChallengeRepository } from "@/services/mock-challenge-repository";

async function HomeContent() {
  const [featured, challenges] = await Promise.all([
    mockChallengeRepository.getFeaturedChallenge(),
    mockChallengeRepository.listChallenges(),
  ]);

  return (
    <>
      {featured ? <FeaturedVault challenge={featured} /> : null}
      <HowItWorks />
      <DiscoveryPreview challenges={challenges.slice(0, 6)} />
      <TrustSection />
    </>
  );
}

export default function HomePage() {
  return (
    <>
      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-6">
        <MockDataBanner message="Home preview still uses demo fixtures. Connect a Devnet wallet from the header. On-chain discovery lives on the challenges board." />
      </div>
      <HeroSection />
      <Suspense
        fallback={
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
            <ChallengeGridSkeleton count={3} />
          </div>
        }
      >
        <HomeContent />
      </Suspense>
    </>
  );
}
