import { useEffect, useState } from 'react'

// A history navigation can restore the exact React tree that left for
// PayPal, including the disabled checkout buttons and spinner.
export function useCheckoutPending() {
  const [pending, setPending] = useState(null)
  useEffect(() => {
    const restore = event => { if (event.persisted) setPending(null) }
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [])
  return [pending, setPending]
}
