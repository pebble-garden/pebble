import { createContext, useContext } from "react";
import type { AccountSummary } from "../../../shared/account";
import type { Session } from "../auth/session-store";
import type { useAccountSummary } from "../auth/useAccountSummary";

/** The signed-in user, their account summary once it has been read, and the writes that change it. */
type Current = ReturnType<typeof useAccountSummary> & { session: Session; account: AccountSummary };
export const CurrentContext = createContext<Current | null>(null);
export function useCurrent() {
  const value = useContext(CurrentContext);
  if (!value) throw new Error("Signed-in account required");
  return value;
}
