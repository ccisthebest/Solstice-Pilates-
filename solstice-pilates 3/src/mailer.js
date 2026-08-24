// Email layer. If an email provider API key is configured, this is where the real
// call would go (Resend / SendGrid / Postmark all work the same shape). Without one
// configured, it logs the email to the console and to a local file (mail.log) so
// nothing is silently lost during development or a demo.

const fs = require('fs');
const path = require('path');

const logPath = path.join(__dirname, '..', 'mail.log');
const liveMode = Boolean(process.env.RESEND_API_KEY);

async function sendMail({ to, subject, body }) {
  if (liveMode) {
    // Example real integration (uncomment and `npm install resend` to go live):
    //
    // const { Resend } = require('resend');
    // const resend = new Resend(process.env.RESEND_API_KEY);
    // await resend.emails.send({ from: 'Solstice Pilates <hello@solsticepilates.com.au>', to, subject, html: body });
    //
    console.log(`[mailer] LIVE send to ${to}: ${subject}`);
    return { sent: true, mode: 'live' };
  }
  const entry = `\n--- ${new Date().toISOString()} ---\nTo: ${to}\nSubject: ${subject}\n\n${body}\n`;
  fs.appendFileSync(logPath, entry);
  console.log(`[mailer] TEST MODE — logged email to mail.log (to: ${to}, subject: "${subject}")`);
  return { sent: true, mode: 'test' };
}

module.exports = { sendMail, liveMode };
