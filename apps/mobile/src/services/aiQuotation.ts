import api from './api';
import type { BookingPreset } from './bookings';

// ─── AI ใบเสนอราคา (AI fills the booking form from the chat, admin confirms) ─────
// Mirrors dashboard/src/lib/api-service.ts.

export type AiConfidence = 'sure' | 'guess' | 'unknown';
export interface AiQuoteField {
  value: any;
  confidence: AiConfidence;
  evidence?: string;
}
export interface AiQuoteQuestion {
  field: string;
  question: string;
  options: { label: string; value: any }[];
}
export interface AiQuoteDraft {
  draftId: string;
  externalRef: string;
  summary: string;
  fields: Record<string, AiQuoteField>;
  questions: AiQuoteQuestion[];
  warnings: string[];
  chatName: string;
  chatPhone: string | null;
}
/** what the admin confirms: the booking preset + customer, venue and billing details */
export interface AiQuoteInput extends BookingPreset {
  customerName: string;
  phone: string;
  venue?: string;
  floor?: string;
  tambon?: string;
  zip?: string;
  billingName?: string;
  taxId?: string;
  billingAddress?: string;
}
export interface AiQuoteResult {
  docNo: string;
  editUrl: string;
  publicUrl: string | null;
  grandTotal: number;
  reused: boolean;
  warnings: string[];
}

/** AI reads the chat (10–30 s). Nothing is created yet. */
export async function draftAiQuotation(customerId: string): Promise<AiQuoteDraft> {
  const { data } = await api.post('/ai-quotation/draft', { customerId }, { timeout: 90000 });
  return { ...data, fields: data?.fields || {}, questions: data?.questions || [], warnings: data?.warnings || [] };
}

/** Admin confirmed → quotation in IRIS Quotation (idempotent per draft). Not sent to the customer. */
export async function createAiQuotation(draftId: string, input: AiQuoteInput): Promise<AiQuoteResult> {
  const { data } = await api.post(`/ai-quotation/${encodeURIComponent(draftId)}/create`, input, { timeout: 60000 });
  return { ...data, warnings: data?.warnings || [] };
}
