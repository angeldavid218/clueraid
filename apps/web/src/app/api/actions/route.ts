import { ACTIONS_CORS_HEADERS, actionsJson } from "@/lib/solana/actions";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: ACTIONS_CORS_HEADERS });
}

export function GET() {
  return actionsJson({
    rules: [
      {
        pathPattern: "/api/actions/challenges/**",
        apiPath: "/api/actions/challenges/**",
      },
    ],
  });
}
