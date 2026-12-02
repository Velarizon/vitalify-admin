export type VitalifyRenewalQuote = { status: 'new' } | {
  status: 'linked'
  paidUntil: string
  amount: number
  addonAmount: number
}

export type VitalifyRenewalReceipt = {
  orderId: string
  status: 'issued' | 'pending' | 'redeemed' | 'expired'
  code?: string
  email: string
  paidUntil: string
  paymentId: number
}

type Selection = { clientId: number; locationId: number; planId?: number }

type RenewalRequest = (Selection & (
  { action: 'quote' | 'latest' } |
  { action: 'receipt'; orderId: string } |
  { action: 'checkout'; orderId: string; amount: number; paidUntil: string; paymentMethod: string }
))

export class VitalifyRenewalRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function requestVitalifyRenewal<T>(input: RenewalRequest): Promise<T> {
  const response = await fetch('/api/vitalify/renewal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const payload = await response.json()
  if (!response.ok) throw new VitalifyRenewalRequestError(payload.error ?? 'No se pudo procesar la renovación Vitalify', response.status)
  return payload as T
}
