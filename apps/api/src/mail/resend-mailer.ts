import { Logger } from '@nestjs/common';
import type { InvitationEmail, Mailer, PassportShareEmail } from './mailer';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const dateEl = (d: Date) =>
  new Intl.DateTimeFormat('el-GR', { dateStyle: 'long', timeZone: 'Europe/Athens' }).format(d);

const ROLE_EL: Record<string, string> = {
  owner: 'Ιδιοκτήτης',
  admin: 'Διαχειριστής',
  agronomist: 'Γεωπόνος',
  farm_manager: 'Υπεύθυνος εκμετάλλευσης',
  worker: 'Εργάτης',
  viewer: 'Θεατής',
};

function layout(title: string, body: string, buttonUrl: string, buttonText: string): string {
  return `<!doctype html><html lang="el"><body style="margin:0;background:#f4f6f1;font-family:Arial,Helvetica,sans-serif;color:#1f2a1f">
<div style="max-width:520px;margin:0 auto;padding:24px">
<div style="background:#fff;border-radius:12px;padding:28px;border:1px solid #e1e6dc">
<div style="font-weight:700;color:#2f6b2f;font-size:18px;margin-bottom:16px">AgroOS</div>
<h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>
${body}
<p style="margin:24px 0"><a href="${esc(buttonUrl)}" style="background:#2f6b2f;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;display:inline-block">${esc(buttonText)}</a></p>
<p style="font-size:12px;color:#6b776b">Αν το κουμπί δεν λειτουργεί, αντιγράψτε αυτή τη διεύθυνση στον browser:<br>${esc(buttonUrl)}</p>
</div></div></body></html>`;
}

/**
 * Sends email through Resend's HTTPS API (no extra dependency). Failures are
 * logged and thrown so the caller can decide; callers never include secrets other
 * than the one-time link the recipient needs.
 */
export class ResendMailer implements Mailer {
  private readonly logger = new Logger('ResendMailer');

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async send(to: string, subject: string, html: string, text: string): Promise<void> {
    const res = await this.fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [to], subject, html, text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      this.logger.error(`Resend rejected an email (${res.status}): ${detail}`);
      throw new Error(`Email provider error ${res.status}`);
    }
  }

  async sendInvitation(m: InvitationEmail): Promise<void> {
    const role = ROLE_EL[m.role] ?? m.role;
    const body = `<p>Ο/Η ${esc(m.inviterEmail)} σας προσκαλεί στον οργανισμό <b>${esc(m.organizationName)}</b> με ρόλο <b>${esc(role)}</b>.</p>
<p>Η πρόσκληση ισχύει έως ${esc(dateEl(m.expiresAt))}.</p>`;
    await this.send(
      m.to,
      `Πρόσκληση στο AgroOS: ${m.organizationName}`,
      layout('Έχετε πρόσκληση', body, m.acceptUrl, 'Αποδοχή πρόσκλησης'),
      `Ο/Η ${m.inviterEmail} σας προσκαλεί στο "${m.organizationName}" (${role}). Αποδοχή έως ${dateEl(m.expiresAt)}: ${m.acceptUrl}`,
    );
  }

  async sendPassportShare(m: PassportShareEmail): Promise<void> {
    const until = m.expiresAt ? `Η πρόσβαση ισχύει έως ${dateEl(m.expiresAt)}.` : 'Η πρόσβαση δεν έχει ημερομηνία λήξης.';
    const note = m.message ? `<p style="background:#f4f6f1;padding:10px 12px;border-radius:8px">${esc(m.message)}</p>` : '';
    const body = `<p>Ο/Η ${esc(m.sharedBy)} (${esc(m.organizationName)}) μοιράστηκε μαζί σας το Ψηφιακό Διαβατήριο του αγροτεμαχίου <b>${esc(m.parcelName)}</b>.</p>${note}<p>${esc(until)} Για να το δείτε, συνδεθείτε με αυτό το email.</p>`;
    await this.send(
      m.to,
      `Κοινοποίηση διαβατηρίου: ${m.parcelName}`,
      layout('Κοινοποίηση διαβατηρίου αγροτεμαχίου', body, m.viewUrl, 'Άνοιγμα διαβατηρίου'),
      `${m.sharedBy} μοιράστηκε το διαβατήριο του "${m.parcelName}". ${until} ${m.viewUrl}`,
    );
  }
}
