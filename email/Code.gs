/**
 * Part Inspector — email sender (Google Apps Script, runs under your Google account).
 *
 * Setup (once, about 3 minutes):
 *  1. Go to https://script.google.com → New project. Paste this whole file. Save.
 *  2. Change SECRET below to your own random words (the headset must send the same text).
 *  3. Deploy → New deployment → type "Web app".
 *     Execute as: Me.   Who has access: Anyone.   → Deploy → allow the permissions.
 *  4. Copy the "Web app URL" (ends with /exec).
 *  5. On the headset, in Part Inspector (section 5 · Report → Email setup), paste the URL and the SECRET.
 *
 * The app sends: { secret, to, cc, subject, body, attachments: [{ name, mimeType, data(base64) }] }
 * Gmail allows about 25 MB of attachments per email and ~100 emails/day on a free account.
 */
const SECRET = 'change-me-to-your-own-words';

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.secret !== SECRET) return out({ ok: false, error: 'Wrong secret' });
    const to = String(d.to || '').trim();
    if (!/^[^@\s,]+@[^@\s,]+(\s*,\s*[^@\s,]+@[^@\s,]+)*$/.test(to)) return out({ ok: false, error: 'Bad recipient address' });
    const attachments = (d.attachments || []).map((a) =>
      Utilities.newBlob(Utilities.base64Decode(a.data), a.mimeType || 'application/octet-stream', a.name));
    MailApp.sendEmail({
      to: to,
      cc: d.cc || '',
      subject: String(d.subject || 'Inspection report').slice(0, 200),
      body: String(d.body || ''),
      attachments: attachments,
      name: 'Part Inspector',
    });
    return out({ ok: true, remaining: MailApp.getRemainingDailyQuota() });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function doGet() {
  return out({ ok: true, service: 'Part Inspector email sender' });
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
