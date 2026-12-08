// CHA 컬러 보정: 장기 품절로 창고 기준판매량이 0 가까이 내려간 BK 아닌 컬러 창고에, 그 컬러 자신의 "실출고 기준치"를 바닥값으로 깐다.
//
// 실출고 기준치 = clean day(4개 창고 재고가 전부 30개 이상인 날)의 창고별 하루 평균 출고. 실출고 비율과 같은 날짜 규칙이되,
//   너무 오래된 날은 쓰지 않도록 기준일 전 최근 COLOR_FIX_WINDOW_DAYS일 안에서 최근부터 최대 84일만 쓴다.
//   재고가 있을 때 그 창고에서 팔리던 양이라 품절로 덜 팔린 것도, 다른 창고에서 넘어온 주문도 섞이지 않는다.
// 최근 추세는 따로 곱하지 않는다 — 엔진이 이 값에 작년 추세를 곱하므로, 최근 추세까지 곱하면 추세가 두 번 들어간다.
// 원래 창고 기준판매량(추세 곱하기 전)이 COLOR_FIX_MAX_BASE 미만인 ON 창고만 올린다(내리지 않음). BK(TDBK·VLBK 등 검정 계열 포함)는 바꾸지 않는다.

import { RATIO_WAREHOUSES, type RatioWh } from "@/lib/calc/rebalance";
import { isWhOn } from "@/lib/calc/skuRules";
import type { WhKey } from "@/lib/calc/shipCalc";

/** 이 값 미만인 창고 기준판매량만 보정한다(장기 품절로 0 가까이 내려간 창고). */
export const COLOR_FIX_MAX_BASE = 1;
/** 기준치에 쓸 clean day 범위: 기준일 전 최근 며칠 (그 안에서 최근부터 최대 COLOR_FIX_MAX_DAYS일). */
export const COLOR_FIX_WINDOW_DAYS = 180;
const COLOR_FIX_MAX_DAYS = 84;

/** SKU → 창고별 보정 바닥값(1일, 실출고 기준치). */
export type ColorFixBase = Record<string, Partial<Record<RatioWh, number>>>;

/** 보정 대상: CHA로 시작하고 BK가 아닌 컬러 SKU (4번째 마디가 컬러). 원단만 다른 검정(TDBK 테디, VLBK 벨벳, PUBK 등)도 BK로 보고 뺀다. */
export function isColorFixSku(sku: string): boolean {
    const p = sku.split("-");
    return sku.startsWith("CHA-") && p.length >= 4 && !p[3].endsWith("BK");
}

type DailyQty = { CA_QTY: number; TX_QTY: number; NJ_QTY: number; GA_QTY: number };
const QTY_KEY: Record<RatioWh, keyof DailyQty> = { CA: "CA_QTY", TX: "TX_QTY", NJ: "NJ_QTY", GA: "GA_QTY" };

/**
 * 한 SKU의 보정 바닥값. allCleanDays: 그 SKU의 clean day 전체(YYYY-MM-DD, 최근 순), shipDays: 날짜 → 창고그룹 출고수량,
 * refDate: 기준일(YYYY-MM-DD). 최근 180일 안 clean day가 없거나 실출고 기준치가 전부 0이면 null.
 */
export function computeColorFixBase(allCleanDays: string[], shipDays: Map<string, DailyQty> | undefined, refDate: string): Partial<Record<RatioWh, number>> | null {
    const [y, m, d] = refDate.split("-").map(Number);
    const from = new Date(Date.UTC(y, m - 1, d - COLOR_FIX_WINDOW_DAYS)).toISOString().slice(0, 10);
    const cleanDays = allCleanDays.filter(day => day >= from).slice(0, COLOR_FIX_MAX_DAYS);
    if (cleanDays.length === 0 || !shipDays) return null;
    const perWh = {} as Record<RatioWh, number>;
    for (const wh of RATIO_WAREHOUSES) perWh[wh] = cleanDays.reduce((a, d) => a + (shipDays.get(d)?.[QTY_KEY[wh]] ?? 0), 0) / cleanDays.length;
    if (RATIO_WAREHOUSES.every(wh => perWh[wh] <= 0)) return null;

    const out: Partial<Record<RatioWh, number>> = {};
    for (const wh of RATIO_WAREHOUSES) out[wh] = Math.round(perWh[wh] * 100) / 100;
    return out;
}

/** 보정 훅: 장기 품절 창고(기준판매량 1 미만, ON)만 바닥값까지 올린다. */
export function buildColorFixHook(colorFixBase: ColorFixBase): (sku: string, wh: WhKey, baseDaily: number) => number {
    return (sku, wh, baseDaily) => {
        if (baseDaily >= COLOR_FIX_MAX_BASE || !RATIO_WAREHOUSES.includes(wh as RatioWh) || !isWhOn(sku, wh)) return baseDaily;
        const floor = colorFixBase[sku]?.[wh as RatioWh];
        return floor == null ? baseDaily : Math.max(baseDaily, floor);
    };
}
