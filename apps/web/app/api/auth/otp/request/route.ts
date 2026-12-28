import {
  getAuthHandlers
} from "../../../../../src/server/auth-runtime";

export const runtime = "nodejs";

export async function POST(
  request: Request
): Promise<Response> {
  return getAuthHandlers().requestOtp(
    request
  );
}