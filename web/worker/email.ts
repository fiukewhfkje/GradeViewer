import { ApiError } from "./provider";
import type { AdminOverview, RequestCodeResponse } from "../shared/contracts";
export interface EmailEnv {
  RESEND_API_KEY?: string;
  AUTH_FROM_EMAIL?: string;
  AUTH_EMAIL_WEBHOOK_URL?: string;
  AUTH_EMAIL_WEBHOOK_SECRET?: string;
  DEV_AUTH_MODE?: string;
}
export function emailDeliveryMode(
  env: EmailEnv,
): AdminOverview["deployment"]["emailDelivery"] {
  if (env.RESEND_API_KEY && env.AUTH_FROM_EMAIL) return "resend";
  if (env.AUTH_EMAIL_WEBHOOK_URL) return "webhook";
  if (env.DEV_AUTH_MODE === "1") return "dev";
  return "unconfigured";
}
export function emailCodeEnabled(env: EmailEnv): boolean {
  return emailDeliveryMode(env) !== "unconfigured";
}
export async function sendLoginCode(
  env: EmailEnv,
  message: { email: string; code: string; expiresMinutes: number },
  send: typeof fetch = fetch,
): Promise<Pick<RequestCodeResponse, "delivery" | "devCode">> {
  const { email, code, expiresMinutes } = message;
  const resend = env.RESEND_API_KEY && env.AUTH_FROM_EMAIL;
  const url = resend
    ? "https://api.resend.com/emails"
    : env.AUTH_EMAIL_WEBHOOK_URL;
  const unavailable = new ApiError(503, "emailDeliveryUnavailable");
  if (!url) {
    if (env.DEV_AUTH_MODE === "1") return { delivery: "dev", devCode: code };
    throw unavailable;
  }
  const secret = resend ? env.RESEND_API_KEY : env.AUTH_EMAIL_WEBHOOK_SECRET;
  const note =
    "This code expires in " +
    expiresMinutes +
    " minutes. If you didn't request it, ignore this email.";
  const body = resend
    ? {
        from: env.AUTH_FROM_EMAIL,
        to: [email],
        subject: "Your GradeViewer sign-in code",
        text: "Your GradeViewer sign-in code is " + code + ".\n\n" + note,
        html:
          "<p>Your GradeViewer sign-in code is</p><p><strong>" +
          code +
          "</strong></p><p>" +
          note +
          "</p>",
      }
    : message;
  try {
    if (new URL(url).protocol !== "https:") throw unavailable;
    const response = await send(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        "Content-Type": "application/json",
        ...(secret ? { Authorization: "Bearer " + secret } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw unavailable;
    return { delivery: resend ? "email" : "webhook" };
  } catch {
    throw unavailable;
  }
}
