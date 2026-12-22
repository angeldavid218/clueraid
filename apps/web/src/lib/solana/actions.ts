export const ACTIONS_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Content-Encoding, Accept-Encoding",
};

export function actionsJson(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: ACTIONS_CORS_HEADERS,
  });
}
