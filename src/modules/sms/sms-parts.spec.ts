import { SMS_TEXT } from 'src/modules/auth/services/customer-otp.service';
import { SMS_BRAND_MAX } from 'src/modules/auth/services/sms-brand';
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
});
