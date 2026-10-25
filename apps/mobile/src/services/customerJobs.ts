import api from './api';

// ─── iris-job staff-card view of a customer's jobs (read-only) ──────────────
// Mirrors dashboard/src/lib/api-service.ts (CustomerJobDetail).

export type JobPaymentState =
  | { status: 'paid' }
  | { status: 'reviewing'; slipAmount: number | null; slipAt: string | null }
  | { status: 'unpaid' };

export interface CustomerJobDetail {
  pk: number;
  id: string;
  jobNo: string | null;
  job: string | null;
  due: string | null;
  eventTime: string | null;
  type: string | null;
  foodType: string | null;
  city: string | null;
  location: string | null;
  temple: string | null;
  guest: number | null;
  monk: number | null;
  revenue: number | null;
  deposit: number | null;
  balance: number | null;
  payment: { deposit: JobPaymentState; balance: JobPaymentState };
  teamLead: { name: string; phone: string } | null;
  menu: {
    setLabel: string | null;
    dishCount: number;
    drinkCount: number;
    breakCount: number;
    open: boolean;
    /** draft | submitted | confirmed */
    status: string;
    submittedAt: string | null;
    confirmedAt: string | null;
    lockAt: string | null;
    sections: { title: string | null; items: string[] }[];
    note: string | null;
  } | null;
  viewUrl: string | null;
}

export async function getCustomerJobDetails(customerId: string): Promise<CustomerJobDetail[]> {
  const { data } = await api.get(`/users/${customerId}/job-details`, { timeout: 20000 });
  return Array.isArray(data?.jobs) ? data.jobs : [];
}

export async function getJobViewLink(customerId: string, jobPk: number): Promise<string> {
  const { data } = await api.post(`/users/${customerId}/jobs/${jobPk}/view-link`, {});
  return data.url;
}
