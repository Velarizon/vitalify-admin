// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createServiceClient: vi.fn(),
  getUser: vi.fn(),
  gymRenewal: vi.fn(),
}))

vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createServiceClient }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }))
vi.mock('@/lib/vitalify/trainer-app', () => ({ gymRenewal: mocks.gymRenewal }))

import { POST } from '@/app/api/vitalify/renewal/route'

const orderId = '00000000-0000-4000-8000-000000000001'
const selection = { clientId: 6, locationId: 4 }
const checkout = { ...selection, action: 'checkout', orderId, paidUntil: '2026-12-26', amount: 99, paymentMethod: 'card' }

function post(body: object) {
  return POST(new Request('http://localhost/api/vitalify/renewal', { method: 'POST', body: JSON.stringify(body) }))
}

describe('Vitalify renewal checkout', () => {
  let access: { role: string; location_id: number }[]
  let order: object | null
  const rpc = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-26T18:00:00.000Z'))
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only')
    vi.resetAllMocks()
    access = [{ role: 'worker', location_id: 4 }]
    order = null
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'operator' } } })
    mocks.createServiceClient.mockReturnValue({
      from(table: string) {
        const value = () => ({ data: ({
          clients: { company_id: 1, email: ' Client@Example.test ', vitalify_client_id: null,
            vitalify_app_paid_until: null, vitalify_billing_synced_at: null },
          locations: { company_id: 1 }, user_access: access, companies: { vitalify_id: 9 },
          subscriptions: null, vitalify_renewal_orders: order,
          plans: { price: 450, duration: '1 month' },
        } as Record<string, unknown>)[table], error: null })
        const select = () => query
        const query = { select, eq: select, order: select, limit: select, single: value, maybeSingle: value, then: (resolve: (data: unknown) => void) => resolve(value()) }
        return query
      },
      rpc,
    })
    rpc.mockImplementation(async (_functionName, params) => {
      order = { id: orderId, trainer_id: 9, vitalify_client_id: 22, email: 'client@example.test', paid_until: params.p_paid_until, payment_id: 15 }
      return { error: null }
    })
    mocks.gymRenewal.mockResolvedValue({ status: 'linked', clientId: 22, paidUntil: null })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('returns a pending receipt and retries against the original payment without a second write', async () => {
    mocks.gymRenewal.mockImplementation(async input => {
      if (!input.orderId) return { status: 'linked', clientId: 22, paidUntil: null }
      throw new Error('network')
    })
    const first = await post(checkout)
    expect(await first.json()).toMatchObject({ status: 'pending', paymentId: 15, orderId })
    expect(rpc).toHaveBeenCalledWith('record_vitalify_renewal', expect.objectContaining({ p_email: 'client@example.test', p_vitalify_client_id: 22 }))

    mocks.gymRenewal.mockResolvedValue({ status: 'issued', code: 'ABC' })
    const retry = await post(checkout)
    expect(await retry.json()).toMatchObject({ status: 'issued', paymentId: 15, code: 'ABC' })
    expect(await (await post({ ...selection, action: 'receipt', orderId })).json()).toMatchObject({ paymentId: 15 })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('checks eligibility and the confirmed amount before writing the payment', async () => {
    mocks.gymRenewal.mockRejectedValueOnce(new Error('El socio debe vincularse'))
    expect((await post(checkout)).status).toBe(409)
    expect((await post({ ...checkout, amount: 100 })).status).toBe(409)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('quotes the gym renewal amount and the same gym expiration date', async () => {
    const selectedPlan = { ...selection, planId: 17 }
    const quote = await post({ ...selectedPlan, action: 'quote' })
    expect(await quote.json()).toMatchObject({ status: 'linked', amount: 549, addonAmount: 99, paidUntil: '2026-12-26' })
    const result = await post({ ...checkout, ...selectedPlan, amount: 549 })
    expect(result.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('record_vitalify_renewal', expect.objectContaining({ p_plan_id: 17, p_paid_until: '2026-12-26' }))
  })

  it('limits workers to their branch and preserves the new-account path', async () => {
    access = [{ role: 'worker', location_id: 7 }]
    expect((await post(checkout)).status).toBe(403)
    expect(mocks.gymRenewal).not.toHaveBeenCalled()
    access = [{ role: 'admin', location_id: 7 }]
    mocks.gymRenewal.mockResolvedValue({ status: 'new' })
    expect(await (await post({ ...selection, action: 'quote' })).json()).toEqual({ status: 'new' })
    expect(rpc).not.toHaveBeenCalled()
  })
})
