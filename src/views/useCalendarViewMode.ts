import { useState } from 'react'

export type TransactionViewMode = 'calendar' | 'list'

function readStoredViewMode(key: string): TransactionViewMode {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(key)
      if (saved === 'list' || saved === 'calendar') return saved
    }
  } catch {
    // Ignore storage access failures in restricted environments.
  }
  return 'calendar'
}

function writeStoredViewMode(key: string, mode: TransactionViewMode) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, mode)
  } catch {
    // Ignore storage access failures.
  }
}

/**
 * Persists explicit list/calendar choice per page in localStorage (defaulting to calendar),
 * temporarily switches to list while a search query is active, and restores on clear.
 */
export function useCalendarViewMode(storageKey: string, searchActive: boolean) {
  const [explicitMode, setExplicitMode] = useState<TransactionViewMode>(() => readStoredViewMode(storageKey))
  const [searchOverride, setSearchOverride] = useState(false)
  const [prevSearchActive, setPrevSearchActive] = useState(searchActive)

  if (searchActive !== prevSearchActive) {
    setPrevSearchActive(searchActive)
    setSearchOverride(false)
  }

  const viewMode: TransactionViewMode = searchActive && !searchOverride ? 'list' : explicitMode

  const selectMode = (mode: TransactionViewMode) => {
    setExplicitMode(mode)
    writeStoredViewMode(storageKey, mode)
    if (searchActive) setSearchOverride(true)
  }

  return { viewMode, explicitMode, selectMode }
}
