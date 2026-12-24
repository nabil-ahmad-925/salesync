import { z } from 'zod';
import { Id, Money } from './primitives';

export const DealProduct = z.object({
  productId: Id,
  name: z.string(),
  price: Money,
  quantity: z.number().positive(),
  discountPercent: z.number().min(0).max(100),
  taxPercent: z.number().min(0).max(100),
});
export type DealProduct = z.infer<typeof DealProduct>;
