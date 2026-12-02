import { NextResponse } from 'next/server'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { gymRenewal } from '@/lib/vitalify/trainer-app'
import { calculateAppSyncCharge, gymCalendarDate, gymRenewalEndDate, MOBILE_APP_ADDON_PRICE, standaloneRenewalEndDate } from '@/lib/vitalify-billing'
import type { VitalifyRenewalQuote, VitalifyRenewalReceipt } from '@/lib/vitalify/renewal'

export const runtime = 'edge'

class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

type Target = { status: 'new' } | { status: 'linked'; clientId: number; paidUntil: string | null }
type Order = {
  id: string
  trainer_id: number
  vitalify_client_id: number
  email: string
  paid_until: string
  payment_id: number
}

async function receipt(order: Order): Promise<VitalifyRenewalReceipt> {
  const base = { orderId: order.id, paidUntil: order.paid_until, email: order.email, paymentId: order.payment_id }
  try {
    const remote = await gymRenewal<Pick<VitalifyRenewalReceipt, 'status' | 'code'>>({
      trainerId: order.trainer_id, email: order.email, clientId: order.vitalify_client_id,
      orderId: order.id, paidUntil: order.paid_until,
    })
    if (remote?.status === 'issued' && typeof remote.code === 'string') return { ...base, status: 'issued', code: remote.code }
    if (remote?.status === 'redeemed' || remote?.status === 'expired') return { ...base, status: remote.status }
  } catch {
    // The saved payment can be used to retry issuance.
  }
  return { ...base, status: 'pending' }
}

export async function POST(request: Request) {
  try {
    const auth = await createClient()
    const { data: { user } } = await auth.auth.getUser()
    if (!user) throw new RequestError('No autenticado', 401)

    const { action, clientId, locationId, planId, orderId, amount, paidUntil, paymentMethod } = await request.json()
    if (!['quote', 'checkout', 'latest', 'receipt'].includes(action) || !Number.isSafeInteger(clientId) || !Number.isSafeInteger(locationId)
      || (planId !== undefined && !Number.isSafeInteger(planId))) {
      throw new RequestError('Solicitud de renovación inválida', 400)
    }
    if ((action === 'receipt' || action === 'checkout') && (typeof orderId !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(orderId))) {
      throw new RequestError('Folio de renovación inválido', 400)
    }
    if (action === 'checkout' && (!['cash', 'card', 'transfer'].includes(paymentMethod) || !Number.isFinite(amount) || typeof paidUntil !== 'string')) {
      throw new RequestError('Datos de pago inválidos', 400)
    }

    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceKey) throw new RequestError('Renovación Vitalify no configurada', 503)
    const db = createServiceClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const [{ data: client, error: clientError }, { data: location, error: locationError }] = await Promise.all([
      db.from('clients').select('company_id, email, vitalify_client_id, vitalify_app_paid_until, vitalify_billing_synced_at').eq('id', clientId).maybeSingle(),
      db.from('locations').select('company_id').eq('id', locationId).maybeSingle(),
    ])
    if (clientError || locationError) throw clientError ?? locationError
    if (!client?.company_id || client.company_id !== location?.company_id) throw new RequestError('Socio o sucursal inaccesible', 403)

    const { data: access, error: accessError } = await db.from('user_access').select('role, location_id')
      .eq('user_id', user.id).eq('company_id', client.company_id)
    if (accessError) throw accessError
    if (!access.some(row => row.role === 'admin' || (row.role === 'worker' && row.location_id === locationId))) {
      throw new RequestError('Sin acceso a este socio o sucursal', 403)
    }

    if (action !== 'quote') {
      let query = db.from('vitalify_renewal_orders').select('id, trainer_id, vitalify_client_id, email, paid_until, payment_id')
        .eq('client_id', clientId).eq('location_id', locationId)
      if (action !== 'latest') query = query.eq('id', orderId)
      const { data: order, error } = await query.order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (error) throw error
      if (order) return NextResponse.json(await receipt(order), { headers: { 'Cache-Control': 'no-store' } })
      if (action === 'latest') return NextResponse.json(null)
      if (action === 'receipt') throw new RequestError('No se encontró el pago', 404)
    }

    const email = client.email?.trim().toLowerCase()
    if (!email) throw new RequestError('El socio necesita un correo para renovar Vitalify', 400)
    const { data: company, error: companyError } = await db.from('companies').select('vitalify_id').eq('id', client.company_id).single()
    if (companyError) throw companyError
    if (!company.vitalify_id) throw new RequestError('El gimnasio no está registrado en Vitalify', 409)

    let target: Target
    try {
      target = await gymRenewal<Target>({ trainerId: company.vitalify_id, email, clientId: client.vitalify_client_id })
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : 'No se pudo verificar la cuenta de Vitalify', 409)
    }
    if (target.status === 'new') {
      if (action === 'checkout') throw new RequestError('La cuenta cambió. Vuelve a verificar el correo.', 409)
      return NextResponse.json({ status: 'new' } satisfies VitalifyRenewalQuote)
    }

    const { data: subscription, error: subscriptionError } = await db.from('subscriptions').select('id, end_date')
      .eq('client_id', clientId).order('end_date', { ascending: false, nullsFirst: false }).order('id', { ascending: false }).limit(1).maybeSingle()
    if (subscriptionError) throw subscriptionError

    const today = gymCalendarDate()
    const gymEnd = subscription?.end_date?.slice(0, 10) ?? null
    const appEnd = [client.vitalify_app_paid_until?.slice(0, 10), target.paidUntil ? gymCalendarDate(new Date(target.paidUntil)) : null]
      .filter((value): value is string => !!value).sort().at(-1) ?? null

    let endDate = standaloneRenewalEndDate(today, appEnd)
    let addonAmount = MOBILE_APP_ADDON_PRICE
    let planPrice = 0
    if (planId !== undefined) {
      const { data: plan, error: planError } = await db.from('plans').select('price, duration').eq('id', planId)
        .eq('company_id', client.company_id).eq('is_active', true).maybeSingle()
      if (planError) throw planError
      if (!plan) throw new RequestError('El plan seleccionado ya no está disponible', 409)
      planPrice = plan.price ?? 0
      endDate = gymRenewalEndDate(String(plan.duration ?? '1 month'), today, gymEnd)
      addonAmount = client.vitalify_billing_synced_at ? MOBILE_APP_ADDON_PRICE : calculateAppSyncCharge(appEnd, endDate)
    }

    const quote = { status: 'linked', paidUntil: endDate, amount: planPrice + addonAmount, addonAmount } satisfies VitalifyRenewalQuote
    if (action === 'quote') return NextResponse.json(quote)
    if (amount !== quote.amount || paidUntil !== quote.paidUntil) {
      throw new RequestError('El importe o la fecha cambió. Vuelve a revisar el cobro.', 409)
    }

    const { error: paymentError } = await db.rpc('record_vitalify_renewal', {
      p_order_id: orderId, p_operator: user.id, p_client_id: clientId, p_location_id: locationId,
      p_trainer_id: company.vitalify_id, p_vitalify_client_id: target.clientId, p_email: email,
      p_amount: quote.amount, p_payment_method: paymentMethod, p_paid_until: quote.paidUntil, p_today: today,
      p_plan_id: planId ?? null, p_subscription_id: subscription?.id ?? null, p_previous_gym_end: gymEnd,
      p_previous_app_end: client.vitalify_app_paid_until, p_previous_synced_at: client.vitalify_billing_synced_at,
    })
    if (paymentError?.code === '40001') throw new RequestError(paymentError.message, 409)
    if (paymentError) throw paymentError

    const { data: order, error: orderError } = await db.from('vitalify_renewal_orders').select('id, trainer_id, vitalify_client_id, email, paid_until, payment_id')
      .eq('id', orderId).eq('client_id', clientId).eq('location_id', locationId).single()
    if (orderError) throw orderError
    return NextResponse.json(await receipt(order), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof RequestError) return NextResponse.json({ error: error.message }, { status: error.status })
    return NextResponse.json({ error: 'No se pudo completar la operación. Consulta el último código antes de volver a cobrar.' }, { status: 500 })
  }
}
