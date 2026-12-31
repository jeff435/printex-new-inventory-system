import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { sendViaGmail, type MailAttachment } from "@/lib/smtp";

// The Printex server cannot send Gmail itself (its free host blocks mail ports), so it hands each email to this
// route, which sends it through the company Gmail. Only the server that knows MAIL_RELAY_SECRET can use it.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const EMAIL = /^[^@\s<>",;]{1,100}@[^@\s<>",;]{1,100}\.[^@\s<>",;]{2,}$/;

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function POST(req: Request) {
  const secret = process.env.MAIL_RELAY_SECRET || "";
  const user = process.env.GMAIL_USER || "";
  const pass = process.env.GMAIL_APP_PASSWORD || "";
  if (!secret || !user || !pass) {
    return NextResponse.json({ error: "Email is not set up on this website yet." }, { status: 503 });
  }
  if (!same(req.headers.get("x-relay-secret") || "", secret)) {
    return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  }
  let body: { to?: string; subject?: string; html?: string; attachments?: MailAttachment[] };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  const to = String(body.to || "").trim();
  const subject = String(body.subject || "").slice(0, 300);
  const html = String(body.html || "");
  if (!EMAIL.test(to) || !subject || !html || html.length > 2_000_000) {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  const attachments = (Array.isArray(body.attachments) ? body.attachments : [])
    .slice(0, 3)
    .filter((a) => a && typeof a.filename === "string" && typeof a.content_b64 === "string" && a.content_b64.length < 6_000_000)
    .map((a) => ({ filename: a.filename.slice(0, 120), content_b64: a.content_b64, mime: typeof a.mime === "string" ? a.mime.slice(0, 80) : undefined }));
  try {
    await sendViaGmail(user, pass, { to, subject, html, attachments });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[mail-relay]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Gmail refused the message." }, { status: 502 });
  }
}
