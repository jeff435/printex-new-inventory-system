// Tells open copies of the app which build is live. UpdateWatcher compares
// this with the build id baked into the page the user is running and offers
// an instant refresh when they differ.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { id: process.env.NEXT_PUBLIC_BUILD_ID || "dev" },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}
