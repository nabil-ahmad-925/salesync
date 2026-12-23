import { z } from 'zod';
import { Id, Money, Audit } from './primitives';

export const Product = z.object({
  id: Id,
  name: z.string().min(1),
  code: z.string(),
  unit: z.string(),
  price: Money,
  taxPercent: z.number().min(0).max(100),
  isActive: z.boolean(),
}).merge(Audit);
export const DealProduct = z.object({
  productId: Id,
  name: z.string(),
  price: Money,
  quantity: z.number().positive(),
  discountPercent: z.number().min(0).max(100),
  taxPercent: z.number().min(0).max(100),
});
export const CreateProductInput = Product.pick({ name: true, code: true, unit: true, price: true, taxPercent: true, isActive: true })
  .partial({ code: true, unit: true, taxPercent: true, isActive: true });
export type Product = z.infer<typeof Product>;
export type DealProduct = z.infer<typeof DealProduct>;
