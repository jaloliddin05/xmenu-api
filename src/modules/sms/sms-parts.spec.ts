import { SMS_TEXT } from 'src/modules/auth/services/customer-otp.service';
import { ACCOUNT_EXISTS_TEXT } from 'src/modules/auth/services/staff-auth.service';
import { SMS_BRAND_MAX } from 'src/modules/auth/services/sms-brand';
import { ownerSecuritySms } from 'src/modules/auth/step-up/owner-security-texts';
import { STEP_UP_ACTIONS } from 'src/modules/auth/step-up/step-up.decorator';
import { branchEscalationSms } from 'src/modules/order/queue/escalation.processor';
import { smsParts } from './sms-parts';

describe('smsParts', () => {
  it('GSM-7: 160 in one part, then 153 per part', () => {
    expect(smsParts('a'.repeat(160))).toBe(1);
    expect(smsParts('a'.repeat(161))).toBe(2);
    expect(smsParts('a'.repeat(306))).toBe(2);
    expect(smsParts('a'.repeat(307))).toBe(3);
    // The extension table costs two characters
    expect(smsParts('{'.repeat(80))).toBe(1);
    expect(smsParts('{'.repeat(81))).toBe(2);
  });

  it('any other character means UCS-2: 70 in one part, then 67', () => {
    expect(smsParts('я'.repeat(70))).toBe(1);
    expect(smsParts('я'.repeat(71))).toBe(2);
    expect(smsParts('a'.repeat(69) + '№')).toBe(1);
    expect(smsParts('a'.repeat(70) + '№')).toBe(2);
    expect(smsParts('oʻ'.repeat(36))).toBe(2);
  });
});

describe('every SMS text is one part (docs/SMS-TEMPLATES.md)', () => {
  const code = '9'.repeat(6);
  // The longest name smsBrand lets through, in the script that costs most
  const brands = [
    'Я'.repeat(SMS_BRAND_MAX),
    'W'.repeat(SMS_BRAND_MAX),
    'Xmenu',
  ];

  it.each([
    ['customer', brands],
    // Owner codes always name the platform (docs/SMS-TEMPLATES.md, 2)
    ['staff', ['Xmenu']],
  ] as const)('%s codes in every language', (scope, names) => {
    for (const lang of ['ru', 'uz', 'en'] as const)
      for (const brand of names) {
        const text = SMS_TEXT[scope][lang](brand, code);
        expect({ lang, brand, parts: smsParts(text) }).toMatchObject({
          parts: 1,
        });
        // The code appears once
        expect(text.split(code)).toHaveLength(2);
      }
  });

  it('notices and the branch escalation', () => {
    const texts = [
      ACCOUNT_EXISTS_TEXT,
      branchEscalationSms(9999999),
      ...STEP_UP_ACTIONS.flatMap((a) =>
        [undefined, 'click', 'payme'].map((p) => ownerSecuritySms(a, p)),
      ),
    ];
    for (const text of texts)
      expect({ text, parts: smsParts(text) }).toMatchObject({ parts: 1 });
    // The branch SMS stays in GSM-7 (no №)
    expect(branchEscalationSms(1)).not.toContain('№');
  });
});
