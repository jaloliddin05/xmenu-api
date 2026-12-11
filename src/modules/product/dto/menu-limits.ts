import { LANGS } from 'src/infra/http/request-helpers';

/** Bounds of owner-entered menu data (B-16): a price is a whole sum, texts and translation lists are capped. */
export const MAX_PRICE = 100_000_000;
export const MAX_TITLE_LENGTH = 120;
export const MAX_DESCRIPTION_LENGTH = 2000;
export const MAX_TRANSLATIONS = LANGS.length;

/** Upper bounds of the optional nutrition fields (weight in grams or millilitres, the rest per portion). */
export const MAX_WEIGHT = 100_000;
export const MAX_KCAL = 10_000;
export const MAX_NUTRIENT = 10_000;
