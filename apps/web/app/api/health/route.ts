export function GET(): Response {
  return Response.json(
    {
      status: "ok",
      time: new Date().toISOString()
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store"
      }
    }
  );
}