/**
 * Platform defaults written into a new venue's settings rows at signup (organization_settings,
 * organization_order_settings and delivery_settings). They live in the database from then on, so the owner sees and edits
 * them; code that reads settings never falls back to these values (the one exception is the theme,
 * see PLATFORM_THEME). Columns not listed here start
 * empty (NULL): no brand colors, contacts or map, and no delivery zone, so delivery stays
 * unavailable until the owner draws one.
 */
export const PLATFORM_SETTINGS = {
  currency: 'UZS',
  default_language: 'ru',
  languages: ['ru', 'uz', 'en'],
};

/**
 * Neutral colors every front-end shows when the owner has not chosen one (graphite, no accent hue).
 * The single source: GET /tenant/config merges it under the stored theme, and the owner's settings
 * answer carries the merged result as `effectiveTheme` for the preview. Front-ends keep no copy.
 * Keys are exactly THEME_KEYS (organization-settings.ts); a spec guards that. serviceArea (the delivery area
 * on the guest map) follows the brand: the venue's brand color when the owner set one (resolveTheme), this
 * brand otherwise.
 */
const PLATFORM_BRAND = '#2B2B2B';

export const PLATFORM_THEME = {
  background: '#FFFFFF',
  foreground: '#1A1A1A',
  surface: '#FFFFFF',
  mutedSurface: '#F4F4F4',
  muted: '#6B6B6B',
  brand: PLATFORM_BRAND,
  brandForeground: '#FFFFFF',
  danger: '#B42318',
  serviceArea: PLATFORM_BRAND,
};

export const PLATFORM_ORDER_SETTINGS = {
  min_order_pickup: 0,
  delivery_price_step: 100,
  courier_mode: 'own' as const,
  // Payment at delivery: cash only (docs/DELIVERY.md, "Настройки")
  delivery_pay_cash: true,
  delivery_pay_online: false,
  acceptance_timeout_seconds: 300,
  payment_timeout_seconds: 900,
  max_active_orders: 5,
  // Delivery timers (docs/DELIVERY.md, "Настройки")
  pickup_reminder_minutes: 5,
  on_the_way_alert_minutes: 60,
  door_wait_minutes: 10,
  track_preparation: false,
  // Courier pay is not set: nothing is accrued
  courier_pay_per_delivery: null,
  courier_pay_included_km: null,
  courier_pay_per_km: null,
};

/**
 * Delivery pricing of a new venue (docs/DELIVERY.md, section 2): one fixed price of 0 until the owner sets the
 * mode, straight line x 1.3, rounded up to 1000. Delivery stays off until a branch has a zone.
 */
export const PLATFORM_DELIVERY_SETTINGS = {
  pricing_mode: 'fixed' as const,
  fixed_price: 0,
  base_price: 0,
  included_km: 3,
  per_km_price: 0,
  rounding_step: 1000,
  distance_coeff_permille: 1300,
};

/**
 * Channels of a new venue: the QR menu works right after signup, ordering (website and/or Mini App) is
 * off until the owner turns it on and publishes (domain/publication.ts). The website is the default
 * ordering front-end: it needs no Telegram bot.
 */
export const PLATFORM_CHANNELS = {
  qr_enabled: true,
  delivery_enabled: false,
  delivery_mode: 'site',
} as const;
