// GSM 03.38 basic character set; the extension table (^{}\[~]|€) costs two characters each
const GSM7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXTENDED = '^{}\\[~]|€\f';

/** How many characters the text takes in GSM-7, or null when it needs UCS-2 (any Cyrillic letter, №, ʻ…). */
function gsm7Length(text: string): number | null {
  let n = 0;
  for (const ch of text) {
    if (GSM7_BASIC.includes(ch)) n += 1;
    else if (GSM7_EXTENDED.includes(ch)) n += 2;
    else return null;
  }
  return n;
}

/**
 * Parts a text takes, as SMS providers bill it: GSM-7 160 characters (153 per part when longer), otherwise UCS-2
 * 70 (67 per part). docs/SMS-TEMPLATES.md keeps every text at one part.
 */
export function smsParts(text: string): number {
  const gsm = gsm7Length(text);
  const [length, single, multi] =
    gsm === null ? [[...text].length, 70, 67] : [gsm, 160, 153];
  if (length === 0) return 1;
  return length <= single ? 1 : Math.ceil(length / multi);
}
