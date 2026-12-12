// Site-wide links and a tiny path router for the public notice pages.

import { useSyncExternalStore } from 'react'
import { withViewTransition, type MobileTabTransition } from './motion'

export const SITE_HOST = 'wealthline.haomeh.com'
export const SITE_URL = `https://${SITE_HOST}`
export const SUPPORT_URL = 'https://ko-fi.com/haomeh'
export const REPO_URL = 'https://github.com/haomeh/Wealthline'
export const ISSUES_URL = `${REPO_URL}/issues`
export const SECURITY_URL = `${REPO_URL}/security/advisories/new`
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`
export const LICENSE_ZH_URL = `${REPO_URL}/blob/main/LICENSE.zh-TW.md`
// The organization that operates the app; the copyright holder in LICENSE is AUTHOR.
export const OPERATOR = 'haomeh'
export const OPERATOR_URL = 'https://github.com/haomeh'
export const AUTHOR = 'Harvey Chen'
export const AUTHOR_URL = 'https://github.com/zhChenOuO'

// Bump when the privacy policy changes in a way that affects Google user data;
// signed-in users then see a notice in the app (PrivacyNotice in views/Site.tsx).
export const PRIVACY_UPDATED = '2026-10-13'

export const PAGES = {
  privacy: {
    path: '/privacy', title: '隱私權政策', en: 'Privacy Policy',
    description: 'Wealthline 財務資料在瀏覽器處理，依使用模式儲存在你的 Google Drive 或此瀏覽器；下載備份另存於你選擇的位置。Privacy Policy for Google and local modes.',
  },
  terms: {
    path: '/terms', title: '使用條款', en: 'Terms of Service',
    description: 'Wealthline 個人資產統計工具的使用條款。Terms of Service for Wealthline, the open-source personal asset tracker.',
  },
  disclaimer: {
    path: '/disclaimer', title: '免責聲明', en: 'Disclaimer',
    description: 'Wealthline 的報價、匯率與統計僅供參考，不構成投資建議。Quotes, exchange rates and totals in Wealthline are for reference only, not investment advice.',
  },
} as const
export type PageKey = keyof typeof PAGES

// Cloudflare serves index.html for unknown paths (wrangler.jsonc), so these routes work on reload too.
const subscribe = (cb: () => void) => {
  window.addEventListener('popstate', cb)
  return () => window.removeEventListener('popstate', cb)
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname.replace(/\/+$/, '') || '/')
}

export function useRouteLocation(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname + window.location.search)
}

export function usePage(): PageKey | null {
  const path = usePath()
  return (Object.keys(PAGES) as PageKey[]).find((k) => PAGES[k].path === path) ?? null
}

// Each entry this app pushes counts how deep it is, so `goBack` knows whether the previous
// entry is one of ours or a page from before the app was opened.
const depth = (): number => (window.history.state as { depth?: number } | null)?.depth ?? 0

export function navigate(to: string, { replace = false, scroll = 'top', focus, transition = !replace, mobileTransition }: { replace?: boolean; scroll?: 'top' | 'preserve'; focus?: 'cashflow-records'; transition?: boolean; mobileTransition?: MobileTabTransition } = {}) {
  if (to === window.location.pathname + window.location.search) return
  const run = () => {
    if (replace) window.history.replaceState({ depth: depth(), ...(focus && { focus }) }, '', to)
    else window.history.pushState({ depth: depth() + 1, ...(focus && { focus }) }, '', to)
    window.dispatchEvent(new window.PopStateEvent('popstate'))
    if (scroll === 'top') window.scrollTo({ top: 0 })
  }
  if (transition) withViewTransition(run, mobileTransition)
  else run()
}

// Whether the previous history entry is a page of this app.
export const hasPrevious = () => depth() > 0

// Returns to the page the user came from, like the browser's back button; when they arrived
// here directly (a reload or a shared link), replaces this page with `fallback` instead.

export function goBack(fallback: string) {
  if (hasPrevious()) window.history.back()
  else navigate(fallback, { replace: true })
}
