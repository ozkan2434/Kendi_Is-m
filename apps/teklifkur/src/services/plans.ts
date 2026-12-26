export type PlanId = 'tek' | 'ekip' | 'firma';
export interface Plan { id: PlanId; name: string; monthly: number; yearly: number; seats: number; quotes: number | null; watch: boolean; api: boolean }
// Fiyatlar kuruş, KDV hariç. Yıllık = 10 aylık ücret.
export const PLANS: Record<PlanId, Plan> = {
  tek: { id: 'tek', name: 'Tek', monthly: 39000, yearly: 390000, seats: 1, quotes: 40, watch: true, api: false },
  ekip: { id: 'ekip', name: 'Ekip', monthly: 99000, yearly: 990000, seats: 5, quotes: null, watch: true, api: false },
  firma: { id: 'firma', name: 'Firma', monthly: 199000, yearly: 1990000, seats: 15, quotes: null, watch: true, api: true },
};
export const VAT = 20;
export interface OrgPlan { plan: string; plan_status: string; trial_ends_at: Date; period_end: Date | null; is_demo?: boolean }
const GRACE = 3 * 864e5;
/** Yazma erişimi: deneme sürüyorsa ya da ödenmiş dönem (3 gün ek süreyle) geçerliyse. Okuma hiç kapanmaz. */
export function canWrite(o: OrgPlan, now = Date.now()): boolean {
  if (o.plan_status === 'trial') return +o.trial_ends_at > now;
  return !!o.period_end && +o.period_end + (o.plan_status === 'canceled' ? 0 : GRACE) > now;
}
export const planOf = (o: OrgPlan): Plan => PLANS[o.plan as PlanId] ?? PLANS.tek;
export const trialDaysLeft = (o: OrgPlan) => Math.max(0, Math.ceil((+o.trial_ends_at - Date.now()) / 864e5));
