import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ChallengePlayView } from "@/features/challenge-detail/ChallengePlayView";
import {
  getChallengeDetailById,
  getChallengeIdentityById,
  listKnownChallengeIds,
} from "@/services/challenge-catalog";

type ChallengePageProps = {
  params: Promise<{ id: string }>;
};

export async function generateStaticParams() {
  const ids = await listKnownChallengeIds();
  return ids.map((id) => ({ id }));
}

export async function generateMetadata({
  params,
}: ChallengePageProps): Promise<Metadata> {
  const { id } = await params;
  try {
    const challenge = await getChallengeIdentityById(id);

    if (!challenge) {
      return { title: "Challenge not found" };
    }

    return {
      title: challenge.title,
      description: challenge.summary,
    };
  } catch {
    return { title: "Challenge unavailable" };
  }
}

async function ChallengeDetailContent({ id }: { id: string }) {
  const challenge = await getChallengeDetailById(id);

  if (!challenge) {
    notFound();
  }

  return <ChallengePlayView challenge={challenge} />;
}

export default async function ChallengeDetailPage({
  params,
}: ChallengePageProps) {
  const { id } = await params;

  return (
    <Suspense
      fallback={
        <div
          className="mx-auto max-w-6xl px-4 py-10 sm:px-6"
          role="status"
          aria-label="Loading challenge"
        >
          <div className="skeleton h-10 w-full rounded-xl bg-base-300" />
          <div className="skeleton mt-6 h-72 rounded-2xl bg-base-300" />
        </div>
      }
    >
      <ChallengeDetailContent id={id} />
    </Suspense>
  );
}
