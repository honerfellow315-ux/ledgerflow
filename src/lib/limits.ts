import { z } from "zod";

/**
 * Shared numeric bounds for validation. They only reject values that can never be
 * real (NaN/Infinity, absurd magnitudes, a VAT rate over 100%). Normal amounts,
 * including credits/negatives, pass through untouched so no calculation changes.
 *
 * This file lives OUTSIDE `src/lib/server/` on purpose: action files that are
 * imported by client code (via the store) use these schemas, and the import
 * protection plugin denies anything under `**\/server/**` in the client bundle.
 */
export const money = z.number().finite().min(-1_000_000_000).max(1_000_000_000);
export const vatPercent = z.number().finite().min(0).max(100);
export const hoursAmount = z.number().finite().min(0).max(1_000_000);
export const smallNumber = z.number().finite().min(-1_000_000).max(1_000_000);
