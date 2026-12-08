// CHA 컬러 보정: 장기 품절로 창고 기준판매량이 0 가까이 내려간 BK 아닌 컬러 창고에, 그 컬러 자신의 "실출고 기준치"를 바닥값으로 깐다.
//
// 실출고 기준치 = 실출고 비율과 같은 clean day(4개 창고 재고가 전부 30개 이상인 날, 최근부터 최대 84일)의 창고별 하루 평균 출고.
//   재고가 있을 때 그 창고에서 팔리던 양이라 품절로 덜 팔린 것도, 다른 창고에서 넘어온 주문도 섞이지 않는다.
// clean day가 몇 달 전일 수 있으므로 최근 추세를 곱한다: SKU 전체 최근 28일 중앙값 ÷ 실출고 기준치(4창고 합), 0.5~2배로 제한.
// 원래 창고 기준판매량(추세 곱하기 전)이 COLOR_FIX_MAX_BASE 미만인 ON 창고만 올린다(내리지 않음). BK(TDBK·VLBK 등 검정 계열 포함)는 바꾸지 않는다.

import { RATIO_WAREHOUSES, type RatioWh } from "@/lib/calc/rebalance";
import { isWhOn } from "@/lib/calc/skuRules";
import type { Ship2Row, WhKey } from "@/lib/calc/shipCalc";
import type { CapacityTable } from "@/lib/calc/capacity";

/** 이 값 미만인 창고 기준판매량만 보정한다(장기 품절로 0 가까이 내려간 창고). */
export const COLOR_FIX_MAX_BASE = 1;
const RECENT_DAYS = 28;
const TREND_MIN = 0.5;
const TREND_MAX = 2;

/** SKU → 창고별 보정 바닥값(1일, 실출고 기준치 × 최근 추세). */
export type ColorFixBase = Record<string, Partial<Record<RatioWh, number>>>;

/** 보정 대상: CHA로 시작하고 BK가 아닌 컬러 SKU (4번째 마디가 컬러). 원단만 다른 검정(TDBK 테디, VLBK 벨벳, PUBK 등)도 BK로 보고 뺀다. */
export function isColorFixSku(sku: string): boolean {
    const p = sku.split("-");
    return sku.startsWith("CHA-") && p.length >= 4 && !p[3].endsWith("BK");
}

type DailyQty = { CA_QTY: number; TX_QTY: number; NJ_QTY: number; GA_QTY: number };
const QTY_KEY: Record<RatioWh, keyof DailyQty> = { CA: "CA_QTY", TX: "TX_QTY", NJ: "NJ_QTY", GA: "GA_QTY" };

function median(v: number[]): number {
    if (v.length === 0) return 0;
    const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * 한 SKU의 보정 바닥값. cleanDays: 실출고 비율에 쓴 clean day(YYYY-MM-DD), shipDays: 날짜 → 창고그룹 출고수량.
 * clean day가 없거나 실출고 기준치가 0이면 null.
 */
export function computeColorFixBase(cleanDays: string[], shipDays: Map<string, DailyQty> | undefined, refDate: string): Partial<Record<RatioWh, number>> | null {
    if (cleanDays.length === 0 || !shipDays) return null;
    const perWh = {} as Record<RatioWh, number>;
    for (const wh of RATIO_WAREHOUSES) perWh[wh] = cleanDays.reduce((a, d) => a + (shipDays.get(d)?.[QTY_KEY[wh]] ?? 0), 0) / cleanDays.length;
    const baseTotal = RATIO_WAREHOUSES.reduce((a, wh) => a + perWh[wh], 0);
    if (baseTotal <= 0) return null;

    // 최근 28일(기준일 제외) SKU 전체 일별 출고의 중앙값
    const [y, m, d] = refDate.split("-").map(Number);
    const recent: number[] = [];
    for (let i = 1; i <= RECENT_DAYS; i++) {
        const day = shipDays.get(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10));
        recent.push(day ? RATIO_WAREHOUSES.reduce((a, wh) => a + (day[QTY_KEY[wh]] ?? 0), 0) : 0);
    }
    const trend = Math.min(TREND_MAX, Math.max(TREND_MIN, median(recent) / baseTotal));

    const out: Partial<Record<RatioWh, number>> = {};
    for (const wh of RATIO_WAREHOUSES) out[wh] = Math.round(perWh[wh] * trend * 100) / 100;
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

/** 훅이 실제로 값을 올리는 SKU(보정 대상). 기준판매량은 화면 "기준" 규칙과 같은 값으로 본다. */
export function colorFixSkus(table2: Ship2Row[], hook: (sku: string, wh: WhKey, baseDaily: number) => number): Set<string> {
    const out = new Set<string>();
    for (const r of table2) {
        const base = r.avgWins ? r.avgDaily : r.medianDaily;
        if (hook(r.sku, r.wh, base) > base) out.add(r.sku);
    }
    return out;
}

/**
 * 보정 컬러만 다시 계산할 때 쓸 공장 캐파: 원래 캐파 − 보정 안 하는 SKU(BK 포함)의 원래 1주차 선적량 합.
 * BK와 나머지 SKU는 원래 선적량 그대로 두고, 보정 컬러는 남은 캐파 안에서만 깎이게 한다. 캐파는 1주차에만 걸린다.
 */
export function colorFixCapacity(table2: Ship2Row[], capacity: CapacityTable, fixSkus: Set<string>): CapacityTable {
    const fixed = new Map<string, number>();
    for (const r of table2) if (!fixSkus.has(r.sku)) fixed.set(r.factory, (fixed.get(r.factory) ?? 0) + r.shipQty);
    const out: CapacityTable = {};
    for (const [factory, caps] of Object.entries(capacity)) {
        const cap = caps?.[0];
        if (cap == null || !Number.isFinite(cap)) continue;
        out[factory] = [Math.max(0, cap - (fixed.get(factory) ?? 0))];
    }
    return out;
}
