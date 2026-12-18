// 발주량(보정) · 공장 캐파 · 2~3개월 (2026-12-17 현경님: 발주도 선적처럼, mai.neochair.com/procu 와 같은 식)
//
// 발주량(보정) = 창고별(CA·GA·NJ·TX·WF)로 발주 기간(120일, TYJ·DMS 90일)을 하루씩 굴려 끝 재고를 더한다.
//   CA 품절은 다른 창고가 메워 주지 않고 NJ·TX 도 GA 가 대신 출고하지 않으니, SKU 합계가 아니라 창고별로 굴린다.
//   그 날 재고 = 앞 날 재고 + 그 날 도착 − 하루 판매, 0 밑으로 안 감. 기간 뒤 도착은 안 셈.
//   하루 판매 = 선적 엔진 창고별 기준판매량 × 30일 구간 추세(구간 비율 1~2배).
//   매뉴얼 예측은 발주 엔진처럼 (기준일 + 발주 기간) 달 하나만 본다: 값이 있으면 기간 내내 그 값 × 84일 실출고 비율(CA·TX·NJ·GA, 추세 없음).
//   필요재고(보정) = 엔진 45일치 필요재고 그대로 (12-18 현경님: 필요재고는 발주·선적 모두 엔진 기준, 구간별로 굴리는 건 리드타임 소요량만).
//     캐파 단계도 엔진과 같은 단계 값(보유 일수·추세 ½·없음). 발주량(보정) = MIN(MAX(0, 필요재고 − 끝 재고 합), 필요재고).
// 도착일 = PO 목록(이동중재고·선적계획): ETA 가 있으면 그대로, ETD 만 있으면 ETD + CA 45 · GA·TX·NJ 65 · WF 95일,
//   둘 다 없으면 PO 번호 주차(ISO) 월요일을 ETD 로. 도착 주 = ETA + 7일이 속한 주 월요일, 이번 주 전이면 뺀다.
//
// 공장 캐파 = 사이드바 주간 캐파(1주차 칸) × 4 (12-18 현경님: 발주는 월이라 주 값 × 4. 그전엔 같은 칸에 월 값을 따로 넣었음).
//   넘치면 공장마다 ① 보유 45일 → 23일 하루씩 ② 추세 ½ ③ 추세 없음 순서로 줄이고, 캐파 안에 들어오는 단계에서 멈춘다.
// 2·3개월 = 앞 달 예상재고 + 앞 달 발주 − 30일 판매, 45일치 필요재고에서 모자란 만큼 (선적 2~5주차와 같은 식).
//   캐파도 달마다 같은 값으로 걸고, 넘치면 1개월과 같은 순서로 줄인다(12-17 현경님). 앞 달은 줄인 값을 이어받는다.
//
// 발주 잔량 (12-17 현경님, /api/pobal): 가용 = 현재고 + 이동 + 선적계획 + 발주 잔량. 엔진은 가용에, 보정은 도착 날짜가 없어
//   굴리지 않고 기간 끝 재고에 더한다(120일 안에는 실린다고 봄).
// 발주 = 보정만 (12-17 현경님: 엔진은 추세를 1~2 로 잘라 연말 판매를 4월까지 끌고 감). 발주량·요약·2·3개월 = 보정, 보정 못 하면 엔진.
// MAT-ME-BA (isZeroSku) 는 발주량 0.

import type { SummaryRow } from "@/app/api/salessummary/route";
import type { IntransitPoRow, PlanPoRow } from "@/app/api/pomanage/route";
import { newProductDaily, medianTrend, type LogicMode, type TrendMedianWindow } from "./logicMode";
import { WH_GROUPS, type WhKey, type ForecastMap, type TrendMedianByWhMap, TREND_MAX, getManualReferenceDate, manualTargetYm } from "./shipCalc";
import { RATIO_WAREHOUSES, type RatioWh, type ActualRatio } from "./rebalance";
import { computePoCalc, aggregatePoBySku, poHorizonDays, poFactoryOf, PO_NEED_DAYS, PO_FULL_LEVEL, type PoLevel, type PoCalcRowAgg } from "./poCalc";
import { isSkuListed, isZeroSku } from "./skuRules";
import type { CapacityTable } from "./capacity";

const MIN_NEED_DAYS = 23;
/** 발주 캐파 = 주간 캐파 × 이 값 (한 달 = 4주). */
export const PO_CAP_WEEKS = 4;
const DAY = 86_400_000;

/** 캐파가 넘칠 때 차례로 시도하는 단계 (① 45→23일 하루씩, ② 추세 ½, ③ 추세 없음). */
const PO_LEVELS: PoLevel[] = [
    ...Array.from({ length: PO_NEED_DAYS - MIN_NEED_DAYS }, (_, i) => ({ daysCut: i + 1, trendScale: 1 })),
    { daysCut: PO_NEED_DAYS - MIN_NEED_DAYS, trendScale: 0.5 },
    { daysCut: PO_NEED_DAYS - MIN_NEED_DAYS, trendScale: 0 },
];

export function poLevelDays(lv: PoLevel): number {
    return PO_NEED_DAYS - lv.daysCut;
}

/** 줄인 단계 설명 ("" = 줄이지 않음). */
export function poLevelLabel(lv: PoLevel, t: (ko: string, en: string) => string): string {
    if (lv.daysCut === 0 && lv.trendScale === 1) return "";
    const days = `${t("보유", "Cover")} ${poLevelDays(lv)}${t("일", "d")}`;
    if (lv.trendScale === 1) return days;
    return `${days} · ${t("추세", "Trend")} ${lv.trendScale ? "½" : t("없음", "none")}`;
}

// ───────── 도착일 ─────────

// PO 목록 창고 코드 → 창고 그룹 (poManageTable WRHS_GROUPS 와 같음, WF-CAN 은 WF 로)
const WRHS_GROUP: Record<string, WhKey> = {
    "0": "WF", "0-CAN": "WF",
    "14361": "CA", "14630": "CA", "14631": "CA", "24374": "CA",
    "14632": "GA", "14633": "GA", "14635": "GA",
    "14634": "NJ",
    "14636": "TX",
};
/** ETA 가 없을 때 ETD 에서 도착까지 일수. */
const ETD_TO_ETA: Record<WhKey, number> = { CA: 45, GA: 65, TX: 65, NJ: 65, WF: 95 };

/** "20260924" / "2026-09-27" / "2026-09-27T00:00:00.000Z" → 그 날 UTC 자정(ms). 못 읽으면 null. */
function dayMs(v: string | null | undefined): number | null {
    const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec((v ?? "").trim());
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
}

/** 그 날이 속한 주 월요일. */
function monday(ms: number): number {
    return ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY;
}

/** PO-<공장>-<년>-<주차>-<번호> → 그 주(ISO) 월요일. MIX PO(PO-HF-26-MIX-38-60)도 38주차. 못 읽으면 null. */
function poWeekMonday(po: string): number | null {
    const m = /^PO-[A-Z]+-(\d{2})-(?:MIX-)?(\d{1,2})-/.exec(po ?? "");
    if (!m || +m[2] < 1 || +m[2] > 53) return null;
    const jan4 = Date.UTC(2000 + +m[1], 0, 4);
    return monday(jan4) + (+m[2] - 1) * 7 * DAY;
}

/** 기준일(로컬 자정 Date) → UTC 자정(ms). */
function utcDay(d: Date): number {
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

/** SKU|창고 → [기준일부터 며칠째 도착, 수량][] */
export type ArrivalMap = Map<string, [number, number][]>;

export function buildArrivals(intransit: IntransitPoRow[], plan: PlanPoRow[], baseDate?: Date): ArrivalMap {
    const today = utcDay(getManualReferenceDate(true, baseDate));
    const thisMon = monday(today);
    const out: ArrivalMap = new Map();
    for (const d of [...intransit, ...plan]) {
        const wh = WRHS_GROUP[d.WRHS_NM ?? ""];
        if (!wh) continue;
        let eta = dayMs(d.ETA);
        if (eta == null) {
            const etd = dayMs(d.ETD) ?? poWeekMonday(d.PO_NO);
            if (etd == null) continue;
            eta = etd + ETD_TO_ETA[wh] * DAY;
        }
        const t = eta + 7 * DAY;
        if (t < thisMon) continue;
        const day = Math.max(0, Math.round((monday(t) - today) / DAY));
        const key = `${d.ITM_ID}|${wh}`;
        const list = out.get(key);
        if (list) list.push([day, d.QTY ?? 0]);
        else out.set(key, [[day, d.QTY ?? 0]]);
    }
    return out;
}

// ───────── 창고별로 하루씩 굴리기 ─────────

function sumParts(r: SummaryRow, parts: string[], suffix: string): number {
    return parts.reduce((acc, p) => acc + ((r[`${p}_${suffix}` as keyof SummaryRow] as number) ?? 0), 0);
}

type RollResult = { end: number; sold: number };

/** 한 SKU 의 창고별 굴림. trendScale = 캐파 단계의 추세 비율. */
function rollSku(
    r: SummaryRow,
    trendScale: number,
    arrivals: ArrivalMap,
    trendMediansByWh: TrendMedianByWhMap,
    shipRatio84d: Record<string, ActualRatio>,
    manualQty: number | null,
): RollResult {
    const H = poHorizonDays(r.SKU);
    let end = 0, sold = 0;
    for (const [wh, { parts }] of Object.entries(WH_GROUPS) as [WhKey, { parts: string[] }][]) {
        // 기준판매량 = 선적 엔진과 같음: 7일 중앙값이 0이면 중앙값 식과 평균값 식 중 큰 값
        const cy7 = sumParts(r, parts, "CURR_YEAR_1WEEK_SALES_QTY");
        const medianDaily = newProductDaily(cy7, sumParts(r, parts, "CURR_YEAR_1MONTH_SALES_QTY"), sumParts(r, parts, "CURR_YEAR_2MONTH_SALES_QTY"));
        const avgDaily = newProductDaily(sumParts(r, parts, "CURR_YEAR_1WEEK_SALES_AVG"), sumParts(r, parts, "CURR_YEAR_1MONTH_SALES_AVG"), sumParts(r, parts, "CURR_YEAR_2MONTH_SALES_AVG"));
        const base = cy7 === 0 ? Math.max(medianDaily, avgDaily) : medianDaily;
        const isRatioWh = RATIO_WAREHOUSES.includes(wh as RatioWh);
        const { ratios } = medianTrend(isRatioWh ? trendMediansByWh[r.SKU]?.[wh as RatioWh] : undefined);
        const ratio = isRatioWh ? shipRatio84d[r.SKU]?.[wh as RatioWh] : undefined;
        const manual = manualQty != null && ratio != null ? manualQty * ratio : null;
        const rate = (d: number) => manual ?? base * (1 + (Math.min(TREND_MAX, Math.max(1, ratios[Math.min(Math.floor(d / 30), ratios.length - 1)])) - 1) * trendScale);

        const inn = new Map<number, number>();
        for (const [day, q] of arrivals.get(`${r.SKU}|${wh}`) ?? []) if (day < H) inn.set(day, (inn.get(day) ?? 0) + q);
        let stock = sumParts(r, parts, "STOCK");
        for (let d = 0; d < H; d++) {
            stock += inn.get(d) ?? 0;
            const u = rate(d);
            sold += Math.min(stock, u);
            stock = Math.max(0, stock - u);
        }
        end += stock;
    }
    return { end, sold };
}

export type PoFix = {
    /** 예상판매량(0 제외): 재고 0 인 날은 못 판 것으로 본 발주 기간 판매 합 */
    sold: number;
    /** 예상재고(보정): 발주 기간 끝 창고별 재고 합 */
    end: number;
    need: number;
    order: number;
    label: string;
    /** 보정을 못 함(PO 목록을 못 불러옴) → 엔진 값 그대로 */
    none: boolean;
};

/** need = 엔진 필요재고(그 캐파 단계), bal = 발주 잔량 (도착 날짜가 없어 끝 재고에만 더함), zero = MAT-ME-BA (발주 0) */
function fixAt(o: RollResult, need: number, bal: number, zero: boolean): { sold: number; end: number; need: number; order: number } {
    const end = o.end + bal;
    return {
        sold: Math.round(o.sold),
        end: Math.round(end),
        need: Math.round(need),
        order: zero ? 0 : Math.round(Math.min(Math.max(0, need - end), Math.max(0, need))),
    };
}

// ───────── 공장 캐파 맞추기 ─────────

export type PoCapReportRow = {
    factory: string;
    cap: number;
    /** 줄이기 전 발주량 합계 */
    need: number;
    /** 줄인 뒤 발주량 합계 */
    got: number;
    level: PoLevel;
    /** 다 줄여도 캐파를 넘음 */
    over: boolean;
};

/** 공장마다 발주량 합이 캐파를 넘으면 단계를 올려 맞춘다. orderAt(sku, lv) = 그 단계의 발주량. */
function fitCapacity(
    skus: string[],
    capacity: CapacityTable,
    orderAt: (sku: string, lv: PoLevel) => number,
): { levelOf: Map<string, PoLevel>; report: PoCapReportRow[] } {
    const byFactory = new Map<string, string[]>();
    for (const sku of skus) {
        const f = poFactoryOf(sku);
        const list = byFactory.get(f);
        if (list) list.push(sku);
        else byFactory.set(f, [sku]);
    }
    const levelOf = new Map<string, PoLevel>();
    const report: PoCapReportRow[] = [];
    for (const [factory, list] of byFactory) {
        const week = capacity[factory]?.[0];
        const cap = week == null ? undefined : week * PO_CAP_WEEKS;
        const sum = (lv: PoLevel) => list.reduce((acc, sku) => acc + orderAt(sku, lv), 0);
        const need = sum(PO_FULL_LEVEL);
        let level = PO_FULL_LEVEL, got = need, over = false;
        if (cap != null && need > cap) {
            over = true;
            for (const lv of PO_LEVELS) {
                level = lv;
                got = sum(lv);
                if (got <= cap) { over = false; break; }
            }
        }
        for (const sku of list) levelOf.set(sku, level);
        if (cap != null) report.push({ factory, cap, need, got, level, over });
    }
    return { levelOf, report };
}

// ───────── 전체 ─────────

export type PoPlanRow = PoCalcRowAgg & {
    factory: string;
    /** 발주량(1개월)을 캐파로 줄인 단계 설명 */
    capLabel: string;
    /** 발주량(2·3개월)을 캐파로 줄인 단계 설명 */
    monthLabels: [string, string];
    month2: number;
    month3: number;
    fix: PoFix;
    /** 발주량 = 보정 (보정 못 하면 엔진). 요약·정렬에 씀 */
    poQty: number;
};

export function computePoPlan(args: {
    rows: SummaryRow[];
    logicMode: LogicMode;
    shipRatio84d: Record<string, ActualRatio>;
    forecastMap: ForecastMap;
    trendMedians: Record<string, TrendMedianWindow>;
    trendMediansByWh: TrendMedianByWhMap;
    baseDate?: Date;
    capacity: CapacityTable;
    /** PO 목록에서 만든 도착일. null 이면 보정 없이 엔진 값. */
    arrivals: ArrivalMap | null;
    /** SKU 별 발주 잔량 (/api/pobal). 못 불러오면 {} */
    poBal: Record<string, number>;
    t: (ko: string, en: string) => string;
}): { rows: PoPlanRow[]; report: PoCapReportRow[]; reportFix: PoCapReportRow[] } {
    const { rows, logicMode, shipRatio84d, forecastMap, trendMedians, trendMediansByWh, baseDate, capacity, arrivals, poBal, t } = args;

    // 엔진 발주량: 단계마다 한 번씩 계산해 둔다 (IsOn FALSE 는 뺌)
    const engineByLevel = new Map<PoLevel, Map<string, PoCalcRowAgg>>();
    const engineAt = (lv: PoLevel) => {
        let m = engineByLevel.get(lv);
        if (!m) {
            const calc = computePoCalc(rows, logicMode, shipRatio84d, forecastMap, trendMedians, baseDate, lv, poBal).filter(r => isSkuListed(r.sku));
            m = new Map(aggregatePoBySku(calc).map(r => [r.sku, r]));
            engineByLevel.set(lv, m);
        }
        return m;
    };
    const full = engineAt(PO_FULL_LEVEL);
    const skus = [...full.keys()];
    const eng = fitCapacity(skus, capacity, (sku, lv) => engineAt(lv).get(sku)?.finalPoQty ?? 0);

    // 보정: 굴림은 추세 비율마다 한 번 (보유 일수만 줄이는 단계는 끝 재고가 같음). 필요재고는 그 단계의 엔진 값
    const summaryBySku = new Map(rows.map(r => [r.SKU, r]));
    const useManual = logicMode === "manual" || logicMode === "default_manual";
    const rolls = new Map<string, RollResult>();
    const rollAt = (sku: string, trendScale: number): RollResult => {
        const key = `${sku}|${trendScale}`;
        let o = rolls.get(key);
        if (!o) {
            const ym = useManual ? manualTargetYm(poHorizonDays(sku), true, baseDate) : null;
            const manualQty = ym ? forecastMap[sku]?.[ym] ?? null : null;
            o = rollSku(summaryBySku.get(sku)!, trendScale, arrivals!, trendMediansByWh, shipRatio84d, manualQty);
            rolls.set(key, o);
        }
        return o;
    };
    const fixOf = (sku: string, lv: PoLevel) => fixAt(rollAt(sku, lv.trendScale), engineAt(lv).get(sku)?.need45d ?? 0, poBal[sku] ?? 0, isZeroSku(sku));
    const fixed = arrivals ? fitCapacity(skus, capacity, (sku, lv) => fixOf(sku, lv).order) : null;

    // 2·3개월: 앞 달(줄인 값)을 이어받고, 달마다 캐파를 다시 맞춘다. 30일 판매·필요재고는 그 달 단계 값으로.
    //   보정에서 이어감 (1개월 보정 끝 재고 + 보정 발주량, 필요재고도 보정). 보정 못 하면 엔진.
    const state = new Map(skus.map(sku => {
        if (fixed) { const f = fixOf(sku, fixed.levelOf.get(sku) ?? PO_FULL_LEVEL); return [sku, { projected: Math.max(0, f.end), order: f.order }]; }
        const c = engineAt(eng.levelOf.get(sku) ?? PO_FULL_LEVEL).get(sku)!;
        return [sku, { projected: Math.max(0, c.projected120d), order: c.finalPoQty }];
    }));
    const monthAt = (sku: string, lv: PoLevel) => {
        const st = state.get(sku)!, need = fixed ? fixOf(sku, lv).need : engineAt(lv).get(sku)!.need45d, daily = need / poLevelDays(lv);
        const projected = st.projected + st.order - daily * 30;
        return { projected, order: isZeroSku(sku) ? 0 : Math.round(Math.min(Math.max(0, need - projected), Math.max(0, need))) };
    };
    const months = new Map(skus.map(sku => [sku, { orders: [0, 0], labels: ["", ""] as [string, string] }]));
    for (let k = 0; k < 2; k++) {
        const fit = fitCapacity(skus, capacity, (sku, lv) => monthAt(sku, lv).order);
        const next = skus.map(sku => {
            const lv = fit.levelOf.get(sku) ?? PO_FULL_LEVEL, m = monthAt(sku, lv), o = months.get(sku)!;
            o.orders[k] = m.order;
            o.labels[k] = poLevelLabel(lv, t);
            return [sku, { projected: Math.max(0, m.projected), order: m.order }] as const;
        });
        for (const [sku, st] of next) state.set(sku, st);
    }

    const out: PoPlanRow[] = skus.map(sku => {
        const base = full.get(sku)!;
        const lv = eng.levelOf.get(sku) ?? PO_FULL_LEVEL;
        const cut = lv === PO_FULL_LEVEL ? base : engineAt(lv).get(sku)!;
        const row: PoPlanRow = {
            ...base,
            poPred120: cut.poPred120,
            need45d: cut.need45d,
            projected120d: cut.projected120d,
            finalPoQty: cut.finalPoQty,
            factory: poFactoryOf(sku),
            capLabel: poLevelLabel(lv, t),
            monthLabels: months.get(sku)!.labels,
            month2: months.get(sku)!.orders[0],
            month3: months.get(sku)!.orders[1],
            fix: { sold: cut.poPred120, end: Math.max(0, cut.projected120d), need: cut.need45d, order: cut.finalPoQty, label: poLevelLabel(lv, t), none: true },
            poQty: cut.finalPoQty,
        };

        if (fixed) {
            const flv = fixed.levelOf.get(sku) ?? PO_FULL_LEVEL;
            row.fix = { ...fixOf(sku, flv), label: poLevelLabel(flv, t), none: false };
            row.poQty = row.fix.order;
        }
        return row;
    });

    return { rows: out, report: eng.report, reportFix: fixed?.report ?? [] };
}
