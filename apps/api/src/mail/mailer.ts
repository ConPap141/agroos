import { Logger } from '@nestjs/common';

export interface InvitationEmail {
  to: string;
  organizationName: string;
  inviterEmail: string;
  role: string;
  acceptUrl: string;
  expiresAt: Date;
}

export interface PassportShareEmail {
  to: string;
  organizationName: string;
  sharedBy: string;
  parcelName: string;
  viewUrl: string;
  expiresAt: Date | null;
  message: string | null;
}

/** Email provider boundary. Real providers (Resend, Postmark) implement this later. */
export interface Mailer {
  sendInvitation(mail: InvitationEmail): Promise<void>;
  sendPassportShare(mail: PassportShareEmail): Promise<void>;
}

export const MAILER = Symbol('MAILER');

/** Development only: prints the email instead of sending it. Refused in production by config. */
export class LogMailer implements Mailer {
  private readonly logger = new Logger('LogMailer');

  async sendInvitation(mail: InvitationEmail): Promise<void> {
    this.logger.warn(
      `[DEV ONLY - no email sent] Invitation for ${mail.to} to "${mail.organizationName}" as ${mail.role}: ${mail.acceptUrl}`,
    );
  }

  async sendPassportShare(mail: PassportShareEmail): Promise<void> {
    this.logger.warn(
      `[DEV ONLY - no email sent] Passport of "${mail.parcelName}" shared with ${mail.to} by ${mail.sharedBy}: ${mail.viewUrl}`,
    );
  }
}

/** Tests: keeps sent emails in memory. */
export class CaptureMailer implements Mailer {
  readonly sent: InvitationEmail[] = [];
  readonly shares: PassportShareEmail[] = [];

  async sendInvitation(mail: InvitationEmail): Promise<void> {
    this.sent.push(mail);
  }

  async sendPassportShare(mail: PassportShareEmail): Promise<void> {
    this.shares.push(mail);
  }
}
