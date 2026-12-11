import { SetMetadata } from '@nestjs/common';

export const LIVE_READ_ONLY_KEY = 'live:readOnly';

/**
 * A POST that only reads (a calculator, a dry-run check): LiveMutationInterceptor publishes no event and queues no
 * revalidation for it. Without it every non-GET staff route counts as a change of its resource.
 */
export const LiveReadOnly = () => SetMetadata(LIVE_READ_ONLY_KEY, true);
