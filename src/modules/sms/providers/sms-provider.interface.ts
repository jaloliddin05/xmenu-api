export const SMS_PROVIDER = 'SMS_PROVIDER';

/** Why an SMS is sent: kept with the delivery record (sms_message) and in the daily counters. */
export const SMS_PURPOSES = ['guest_otp', 'staff_otp'] as const;
export type SmsPurpose = (typeof SMS_PURPOSES)[number];

/** What a code is for: the provider's fixed template follows it (devsms universal OTP). */
export const SMS_OTP_KINDS = ['confirm', 'reset', 'register', 'login'] as const;
export type SmsOtpKind = (typeof SMS_OTP_KINDS)[number];

/** The code itself, for providers that fill their own template instead of sending our text. */
export interface SmsOtp {
  code: string;
  kind: SmsOtpKind;
  /** The venue name as `smsBrand` cleans it */
  brand: string;
}

export interface SmsSendOptions {
  /** The venue the SMS is sent for: counted towards its daily ceiling too. None: the platform's own (owners). */
  tenantId?: string;
  purpose: SmsPurpose;
  /**
   * Stable key of one logical message (a queue job id): a retry with the same key is not sent or charged twice.
   * None: a new message every call.
   */
  idempotencyKey?: string;
  /** The text with its variables left as {code}, {brand}…: the only form an ops alert may quote. */
  template?: string;
  /** Set for every code SMS: devsms sends the code in its own template and ignores the text. */
  otp?: SmsOtp;
}

export interface SmsSendResult {
  /** The provider holds the SMS for moderation: it may arrive late (a provider's moderation). */
  delayed: boolean;
}

export interface SmsProvider {
  /**
   * phone — E.164 (+998...). Throws on failure. No automatic retries here (an SMS must not go twice). Nothing
   * returned = sent, not delayed.
   */
  send(
    phone: string,
    text: string,
    opts: SmsSendOptions,
  ): Promise<SmsSendResult | void>;
}

/** What the wrapper (BudgetedSmsProvider) hands to the chosen provider with every SMS. */
export interface SmsTransportMeta {
  /** Our id of the message (sms_message.id): the provider's externalId, never the phone or the code */
  messageId: string;
  idempotencyKey: string;
  otp?: SmsOtp;
}

/** What a provider knows right after accepting an SMS; providers without delivery reports return nothing. */
export interface SmsTransportResult {
  providerId?: string;
  status?: string;
  parts?: number;
  cost?: number;
  delayed?: boolean;
}

/** One SMS provider (eskiz, devsms, telegram, console) behind the daily ceilings and the delivery record. */
export interface SmsTransport {
  readonly name: string;
  send(
    phone: string,
    text: string,
    meta: SmsTransportMeta,
  ): Promise<SmsTransportResult | void>;
}
