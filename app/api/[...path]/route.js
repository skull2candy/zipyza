import { handleRequest } from "../../../src/server/api.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function route(request, { params }) {
  const { path } = await params;
  return handleRequest(request, path);
}

export { route as GET, route as POST, route as PUT, route as DELETE };
