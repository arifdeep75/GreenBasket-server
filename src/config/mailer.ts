import nodemailer from "nodemailer";
import { env } from "./env.js";

type MailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

async function sendWithResend(message: MailMessage): Promise<void> {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
    }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Resend email failed (${response.status}): ${detail.slice(0, 300)}`);
  }
}

async function sendWithSmtp(message: MailMessage): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth:
      env.SMTP_USER && env.SMTP_PASS
        ? { user: env.SMTP_USER, pass: env.SMTP_PASS }
        : undefined,
  });

  await transporter.sendMail({
    from: env.MAIL_FROM,
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function isEmailConfigured(): boolean {
  return Boolean(env.RESEND_API_KEY || (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS));
}

export async function sendMail(message: MailMessage): Promise<void> {
  if (env.RESEND_API_KEY) {
    await sendWithResend(message);
    return;
  }

  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
    await sendWithSmtp(message);
    return;
  }

  throw new Error("No email provider configured. Set RESEND_API_KEY or SMTP_* variables.");
}

type ResetPasswordInput = {
  to: string;
  name: string;
  url: string;
};

export async function sendPasswordResetEmail({ to, name, url }: ResetPasswordInput): Promise<void> {
  const firstName = escapeHtml(name.split(" ")[0] || "there");
  const safeUrl = escapeHtml(url);

  const text = [
    `Hi ${name.split(" ")[0] || "there"},`,
    "",
    "We received a request to reset your GreenBasket password.",
    "Open the link below within the next 60 minutes to choose a new password:",
    url,
    "",
    "If you did not request this, you can safely ignore this email — your password will stay the same.",
    "",
    "— The GreenBasket team",
  ].join("\n");

  const html = `
  <div style="background:#FFF9ED;padding:32px 16px;font-family:Inter,Arial,sans-serif;color:#1A2B23">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #E7DCC8;border-radius:24px;padding:36px 32px">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:#174D36">GreenBasket</p>
      <h1 style="margin:0 0 16px;font-size:26px;line-height:1.2;color:#174D36;font-family:'Plus Jakarta Sans',Arial,sans-serif">Reset your password</h1>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#5F6F67">Hi ${firstName},</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#5F6F67">We received a request to reset your GreenBasket password. This link is valid for 60 minutes.</p>
      <a href="${safeUrl}" style="display:inline-block;background:#174D36;color:#FFF9ED;text-decoration:none;font-weight:700;font-size:15px;padding:14px 26px;border-radius:999px">Choose a new password</a>
      <p style="margin:24px 0 0;font-size:13px;line-height:1.6;color:#5F6F67">Or copy and paste this link into your browser:<br /><span style="word-break:break-all;color:#174D36">${safeUrl}</span></p>
      <hr style="border:none;border-top:1px solid #E7DCC8;margin:26px 0" />
      <p style="margin:0;font-size:13px;line-height:1.6;color:#5F6F67">If you did not request this, you can safely ignore this email — your password will stay the same.</p>
    </div>
  </div>`;

  if (!isEmailConfigured()) {
    if (env.NODE_ENV === "production") {
      console.error("[mail] No email provider configured — password reset email was not sent.");
      return;
    }

    console.info("[mail] No email provider configured (development mode). Password reset link:");
    console.info(`[mail] to=${to} url=${url}`);
    return;
  }

  await sendMail({
    to,
    subject: "Reset your GreenBasket password",
    text,
    html,
  });
}
