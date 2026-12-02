/** Quiet time after which the status of a sent order is asked once (no webhook about it since) */
export const POS_SILENCE_MS = 15 * 60_000;
/** The second and last question when the first one found nothing new */
export const POS_SILENCE_LAST_MS = 60 * 60_000;

/**
 * A sent order iiko has been quiet about for the time of both questions (`silence`, the second found nothing new):
 * the board shows it to the operator (`pos_silent`), who can mark the next step by hand. `lastHeard` is the last
 * iiko event about the order, or the moment it was sent.
 */
export function posSilent(lastHeard: Date | null, now: Date): boolean {
  return (
    lastHeard !== null &&
    now.getTime() - lastHeard.getTime() >= POS_SILENCE_MS + POS_SILENCE_LAST_MS
  );
}
