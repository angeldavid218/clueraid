import { ACTIONS_CORS_HEADERS, actionsJson } from "@/lib/solana/actions";
import { getChallengeDetailById } from "@/services/challenge-catalog";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export function OPTIONS() {
  return new Response(null, { status: 204, headers: ACTIONS_CORS_HEADERS });
}

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  const challenge = await getChallengeDetailById(id);

  if (!challenge) {
    return actionsJson(
      {
        message: "Challenge not found.",
      },
      404,
    );
  }

  return actionsJson({
    icon: "/favicon.ico",
    title: challenge.title,
    description: `${challenge.summary} Viewing only. This Action does not accept a guess and does not return a transaction.`,
    label: "View challenge",
    disabled: true,
    error: {
      message:
        "Create and claim transactions stay unavailable until a verified ClueRaid program supports them.",
    },
    links: {
      actions: [
        {
          label: "Open challenge",
          href: `/challenges/${challenge.id}`,
        },
      ],
    },
  });
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.has("guess") || url.searchParams.has("answer")) {
    return actionsJson(
      {
        message:
          "Guesses are not accepted by this Action. Confidential submission is not routed through a public POST body.",
      },
      400,
    );
  }

  return actionsJson(
    {
      message:
        "This Action is view-only. No transaction is returned until verified create or claim instructions are available.",
    },
    405,
  );
}
