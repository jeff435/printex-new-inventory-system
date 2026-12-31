// A small Gmail sender with no extra packages. It talks SMTP over TLS to smtp.gmail.com (port 465).
// It runs only on the server (the mail relay route), where the Gmail App Password is kept.
import tls from "tls";

export type MailAttachment = { filename: string; content_b64: string; mime?: string };
export type Mail = { to: string; subject: string; html: string; attachments?: MailAttachment[] };

const NL = "\r\n";

function clean(v: string): string {
  return String(v).replace(/[\r\n]+/g, " ").trim();
}

function encodeWord(v: string): string {
  const s = clean(v);
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
}

function wrap64(b64: string): string {
  return (b64.match(/.{1,76}/g) || []).join(NL);
}

function boundary(tag: string): string {
  return `=_${tag}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function buildMime(from: string, fromName: string, mail: Mail): string {
  const outer = boundary("mixed");
  const inner = boundary("alt");
  const plain = mail.html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>|<\/p>|<\/tr>|<\/h\d>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\n{3,}/g, "\n\n").trim();
  const head = [
    `From: ${encodeWord(fromName)} <${clean(from)}>`,
    `To: ${clean(mail.to)}`,
    `Subject: ${encodeWord(mail.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
  ];
  const textPart = [`--${inner}`, 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrap64(Buffer.from(plain, "utf8").toString("base64"))];
  const htmlPart = [`--${inner}`, 'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrap64(Buffer.from(mail.html, "utf8").toString("base64")), `--${inner}--`];
  const files = mail.attachments ?? [];
  if (files.length === 0) {
    return [...head, `Content-Type: multipart/alternative; boundary="${inner}"`, "", ...textPart, ...htmlPart, ""].join(NL);
  }
  const lines = [...head, `Content-Type: multipart/mixed; boundary="${outer}"`, "", `--${outer}`, `Content-Type: multipart/alternative; boundary="${inner}"`, "", ...textPart, ...htmlPart];
  for (const f of files) {
    const name = clean(f.filename).replace(/"/g, "");
    lines.push(`--${outer}`, `Content-Type: ${f.mime || "application/octet-stream"}; name="${name}"`, "Content-Transfer-Encoding: base64", `Content-Disposition: attachment; filename="${name}"`, "", wrap64(f.content_b64.replace(/\s+/g, "")));
  }
  lines.push(`--${outer}--`, "");
  return lines.join(NL);
}

// "dot stuffing": a line that starts with a dot gets a second dot, so it cannot end the message early.
function dataBlock(mime: string): string {
  return mime.replace(/\r?\n/g, NL).replace(/^\./gm, "..") + NL + "." + NL;
}

export function sendViaGmail(user: string, appPassword: string, mail: Mail, fromName = "Printex Engineers"): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: "smtp.gmail.com", port: 465, servername: "smtp.gmail.com" });
    socket.setEncoding("utf8");
    socket.setTimeout(25000, () => fail(new Error("Gmail did not answer in time.")));
    let buffer = "";
    let done = false;
    let waiter: ((code: number, text: string) => void) | null = null;

    function fail(err: Error) {
      if (done) return;
      done = true;
      socket.destroy();
      reject(err);
    }
    function finish() {
      if (done) return;
      done = true;
      socket.end();
      resolve();
    }
    socket.on("error", (e) => fail(e));
    socket.on("close", () => fail(new Error("Gmail closed the connection.")));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      // A reply is finished at a line like "250 text" (a space after the code, not a dash).
      for (;;) {
        const lines = buffer.split(/\r?\n/);
        const last = lines.findIndex((l) => /^\d{3} /.test(l));
        if (last === -1) return;
        const reply = lines.slice(0, last + 1);
        buffer = lines.slice(last + 1).join("\n");
        const w = waiter;
        waiter = null;
        if (w) w(parseInt(reply[last].slice(0, 3), 10), reply.join(" "));
      }
    });

    const expect = (ok: number[]) =>
      new Promise<string>((res, rej) => {
        waiter = (code, text) => (ok.includes(code) ? res(text) : rej(new Error(`Gmail said ${code}: ${text.slice(0, 160)}`)));
      });
    const send = async (line: string, ok: number[]) => {
      const reply = expect(ok);
      socket.write(line + NL);
      return reply;
    };

    (async () => {
      await expect([220]);
      await send("EHLO printex.local", [250]);
      const auth = Buffer.from(`\0${user}\0${appPassword.replace(/\s+/g, "")}`, "utf8").toString("base64");
      await send(`AUTH PLAIN ${auth}`, [235]);
      await send(`MAIL FROM:<${clean(user)}>`, [250]);
      await send(`RCPT TO:<${clean(mail.to)}>`, [250, 251]);
      await send("DATA", [354]);
      const reply = expect([250]);
      socket.write(dataBlock(buildMime(user, fromName, mail)));
      await reply;
      try {
        socket.write("QUIT" + NL);
      } catch {
        /* the message is already accepted */
      }
      finish();
    })().catch((e) => fail(e instanceof Error ? e : new Error(String(e))));
  });
}
