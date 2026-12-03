'use client'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { VitalifyRenewalReceipt } from '@/lib/vitalify/renewal'
import { toast } from 'sonner'

export function VitalifyRenewalReceiptDialog({ receipt, phone, onClose, onRefresh }: {
  receipt: VitalifyRenewalReceipt | null
  phone?: string | null
  onClose: () => void
  onRefresh: () => void
}) {
  const code = receipt?.code
  const date = receipt?.paidUntil.split('-').reverse().join('/')
  const digits = phone?.replace(/\D/g, '') ?? ''
  const number = digits.length === 10 ? `52${digits}` : digits
  const message = `Tu periodo de Vitalify está pagado hasta el ${date}. Inicia sesión con ${receipt?.email} y canjea el código ${code} en Configuración > Suscripción.`

  return (
    <Dialog open={!!receipt} onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{receipt?.status === 'pending' ? 'Pago registrado · código pendiente' : 'Renovación de Vitalify'}</DialogTitle>
          <DialogDescription>Pago #{receipt?.paymentId} · {receipt?.email} · Vigencia pagada hasta el {date}</DialogDescription>
        </DialogHeader>
        {receipt?.status === 'issued' && code && (
          <div className="space-y-2">
            <p className="break-all rounded-md bg-muted p-3 text-center font-mono font-semibold">{code}</p>
            <p className="text-sm text-muted-foreground">El socio debe canjearlo en Configuración → Suscripción con su cuenta habitual.</p>
          </div>
        )}
        {receipt?.status === 'pending' && <p>Reintenta la emisión desde aquí o desde la ficha del socio. El pago ya está registrado.</p>}
        {receipt?.status === 'redeemed' && <p>El socio ya canjeó este código.</p>}
        {receipt?.status === 'expired' && <p>La vigencia pagada ya terminó.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Listo</Button>
          {receipt?.status === 'pending' && <Button onClick={onRefresh}>Reintentar emisión</Button>}
          {code && (
            <Button variant="outline" onClick={async () => {
              try {
                await navigator.clipboard.writeText(code)
                toast.success('Código copiado')
              } catch {
                toast.error('No se pudo copiar el código')
              }
            }}>Copiar</Button>
          )}
          {code && number && (
            <Button onClick={() => window.open(`https://wa.me/${number}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer')}>
              WhatsApp
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
