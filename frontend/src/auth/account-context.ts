import { createContext, useContext } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { Account, SaveAccount } from '../../../shared/account'

export type AccountContextValue = { session: Session | null; account: Account; loaded: boolean; busy: boolean; error: string; save: (value: SaveAccount) => Promise<boolean>; reload: (options?: { restoreFocus?: 'matching-preferences' }) => void | Promise<void>; focusTarget?: 'matching-preferences'; focusRestored?: () => void }
export const AccountContext = createContext<AccountContextValue | null>(null)
export function useAccount() { return useContext(AccountContext) }
