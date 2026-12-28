import {
  getAuthHandlers
} from "../../../../src/server/auth-runtime";

export const runtime = "nodejs";

export async function GET(
  request: Request
): Promise<Response> {
  return getAuthHandlers().me(
    request
  );
}