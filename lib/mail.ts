import nodemailer from "nodemailer";

export const local = () =>
  /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.APP_ORIGIN || "");
export const mode = () => process.env.MAIL_MODE || "console";
export function validAddress(email: string) {
  return (
    email.length <= 254 &&
    /^[a-z0-9_+.-]+@(?:[a-z0-9-]+\.)+[a-z]{2,63}$/i.test(email)
  );
}
export function checkRecipient(to: string) {
  if (!validAddress(to))
    throw new RangeError("Enter one valid recipient email address.");
  if (mode() === "gmail" && /\.(example|invalid|test|localhost)$/i.test(to))
    throw new RangeError(
      "Use a real inbox for Gmail delivery. Example addresses cannot receive mail.",
    );
}
function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
type Message =
  | { org?: string; link: string; message: string; start: string; end: string }
  | { code: string };
export async function deliver(to: string, data: Message) {
  checkRecipient(to);
  const invite = "link" in data;
  const subject = invite
    ? (data.org || "Northbank Security") + " shared a fuel report"
    : "Your Footprove verification code";
  const warning = local()
    ? "This test link only opens on the computer running Footprove."
    : "";
  const body = invite
    ? [
        data.message,
        "Reporting period " + data.start + " to " + data.end,
        "Open the private link and select Send code. A separate email will contain your one-time code.",
        warning,
      ]
        .filter(Boolean)
        .join("\n\n")
    : "Enter this six-digit code on the Footprove page you opened. It expires in 10 minutes and works once. If you did not request it, ignore this email.";
  const text = invite
    ? body + "\n\nView report\n" + data.link
    : "Report code " + data.code + "\n\n" + body;
  const html =
    '<div style="max-width:560px;margin:auto;font:16px/1.6 Arial;color:#0a2540"><h2 style="background:#0a2540;color:white;padding:16px">Footprove</h2><h3>' +
    subject +
    "</h3><p>" +
    escape(body).replaceAll("\n", "<br>") +
    "</p>" +
    (invite
      ? '<a style="display:inline-block;padding:12px 22px;border-radius:6px;background:#0e7a73;color:white" href="' +
        escape(data.link) +
        '">View report</a>'
      : '<strong style="font-size:32px;letter-spacing:6px">' +
        data.code +
        "</strong>") +
    "<p>Keep this message private.</p></div>";
  return sendMail(to, subject, text, html);
}
export function accountMail(to: string, role: string, url: string) {
  checkRecipient(to);
  const subject =
    role === "owner"
      ? "Set up your Footprove owner account"
      : role === "staff"
        ? "Set up your Footprove platform admin login"
        : role === "staff-reset"
          ? "Reset your Footprove platform admin password"
          : role === "reset"
        ? "Reset your Footprove password"
        : "Join Footprove as " + role;
  const info =
    role === "reset" || role === "owner" || role === "staff-reset"
      ? "This link expires in 30 minutes. If you did not request this, ignore the message."
      : "This invitation expires in 48 hours.";
  return sendMail(
    to,
    subject,
    subject + "\n" + info + "\n" + url,
    "<h2>" +
      escape(subject) +
      "</h2><p>" +
      info +
      '</p><a href="' +
      escape(url) +
      '">Continue to Footprove</a>',
  );
}
async function sendMail(
  to: string,
  subject: string,
  text: string,
  html: string,
) {
  if (mode() === "console" && local()) {
    console.info("[Development mail]", to, text);
    return;
  }
  const test =
    mode() === "test" && process.env.APP_ORIGIN === "http://127.0.0.1:4281";
  const user = test ? "sender@footprove.example" : process.env.GMAIL_USER || "";
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, "");
  if (!test && (mode() !== "gmail" || !validAddress(user) || !pass))
    throw new RangeError(
      "Email is not configured. Ask the operator to run npm.cmd run mail:setup.",
    );
  try {
    const smtp = nodemailer.createTransport({
      ...(test
        ? {
            host: "127.0.0.1",
            port: Number(process.env.TEST_MAIL_PORT),
            secure: false,
            ignoreTLS: true,
          }
        : {
            host: "smtp.gmail.com",
            port: 465,
            secure: true,
            auth: { user, pass },
          }),
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    const result = await smtp.sendMail({
      from: { name: "Footprove", address: user },
      to: { name: "", address: to },
      subject,
      text,
      html,
    });
    if (result.accepted.length !== 1) throw Error("Not accepted: " + JSON.stringify(result));
  } catch (e) {
    console.error("Gmail send failed:", e instanceof Error ? e.message : e);
    throw new RangeError(
      "Email delivery failed. Check the sender settings and try again.",
    );
  }
}

export async function staffMail(to: string, body: string, id: string) {
  checkRecipient(to);
  const url = process.env.APP_ORIGIN + "/?id=" + id;
  await sendMail(
    to,
    "Footprove update",
    body + "\n" + url,
    "<p>" + escape(body) + '</p><a href="' + escape(url) + '">Open request</a>',
  );
}
