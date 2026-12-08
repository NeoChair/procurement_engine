// 모델별 비율: 같은 창고에서 같은 모델(SKU 앞 3마디 + 마디 수, 5마디 SKU는 5마디끼리) 안에서 각 SKU가 최근 84일 출고량의 몇 %인지.
// 창고마다 모델 안 SKU 비율의 합이 100%가 된다. 출고가 하나도 없는 모델·창고는 비워 둔다.

import { RATIO_WAREHOUSES, type RatioWh } from "@/lib/calc/rebalance";

/** SKU → 창고 → 모델 안 비율(0~1). */
export type ModelShare = Record<string, Partial<Record<RatioWh, number>>>;

export function modelKey(sku: string): string {
    const p = sku.split("-");
    return `${p.slice(0, 3).join("-")}|${p.length}`;
}

export function computeModelShare(rows: { SKU: string; CA_QTY: number; TX_QTY: number; NJ_QTY: number; GA_QTY: number }[]): ModelShare {
    const qty = (r: (typeof rows)[number], wh: RatioWh) => ({ CA: r.CA_QTY, TX: r.TX_QTY, NJ: r.NJ_QTY, GA: r.GA_QTY })[wh] ?? 0;
    const totals = new Map<string, Record<RatioWh, number>>();
    for (const r of rows) {
        const k = modelKey(r.SKU);
        const t = totals.get(k) ?? { CA: 0, TX: 0, NJ: 0, GA: 0 };
        for (const wh of RATIO_WAREHOUSES) t[wh] += qty(r, wh);
        totals.set(k, t);
    }
    const out: ModelShare = {};
    for (const r of rows) {
        const t = totals.get(modelKey(r.SKU))!;
        const share: Partial<Record<RatioWh, number>> = {};
        for (const wh of RATIO_WAREHOUSES) if (t[wh] > 0) share[wh] = qty(r, wh) / t[wh];
        out[r.SKU] = share;
    }
    return out;
}
