import { z } from 'zod';

export const providerOrderSchema = z.object({
  id: z.string().min(1).max(100),
  type: z.literal('order.created'),
  created_at: z.string().datetime(),
  data: z.object({
    order: z.object({
      id: z.string().min(1).max(100),
      customer_email: z.string().email().max(254),
      total_cents: z.number().int().nonnegative(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      items: z.array(z.object({ sku: z.string().min(1).max(80), quantity: z.number().int().positive() })).min(1).max(100),
    }).strict(),
  }).strict(),
}).strict();

export type ProviderOrder = z.infer<typeof providerOrderSchema>;
export type OrderEvent = {
  eventId: string; eventType: 'order.created'; occurredAt: string;
  order: { orderId: string; customerEmail: string; totalCents: number; currency: string; items: Array<{ sku: string; quantity: number }> };
};

export function normalizeOrder(provider: ProviderOrder): OrderEvent {
  return {
    eventId: provider.id,
    eventType: provider.type,
    occurredAt: provider.created_at,
    order: {
      orderId: provider.data.order.id,
      customerEmail: provider.data.order.customer_email,
      totalCents: provider.data.order.total_cents,
      currency: provider.data.order.currency,
      items: provider.data.order.items.map(({ sku, quantity }) => ({ sku, quantity })),
    },
  };
}
