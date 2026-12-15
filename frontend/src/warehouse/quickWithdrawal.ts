// The 10-second withdrawal (WithdrawalsTab): who the material goes to and
// the quick quantity buttons. Pure, so tests/quickWithdrawal.test.ts can
// check it.

import type { WithdrawalPurpose } from "../shared/types.ts";
import { parseQuantity, roundQuantity, type UnitInfo } from "../shared/quantities.ts";

export const PURPOSES: WithdrawalPurpose[] = ["work_order", "warranty", "internal"];

export const QUICK_STEPS = [1, 5, 10, 20] as const;

// The standing orders the backend books warranty and internal use on.
const STANDING: Record<string, string> = { INTERN: "Intern verkstad", GARANTI: "Garanti/reklamation" };

export function purposeLabel(purpose: WithdrawalPurpose): string {
  if (purpose === "warranty") return "Garanti/reklamation";
  if (purpose === "internal") return "Intern verkstad";
  return "Arbetsorder";
}

/** "INTERN" -> "Intern verkstad"; other numbers as they are. */
export function orderLabel(orderNumber: string): string {
  return STANDING[orderNumber] ?? orderNumber;
}

/** The typed quantity plus `step`, written with a decimal comma. `fresh`
 * (the preset 1 nobody has touched) and text that is not a number start
 * from 0, so the first "+5" gives 5. */
export function addToQuantity(text: string, step: number, part: UnitInfo | null, fresh = false): string {
  const current = fresh ? 0 : (parseQuantity(text, part, true) ?? 0);
  return String(roundQuantity(current + step)).replace(".", ",");
}
