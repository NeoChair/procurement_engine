// 선적량(보정) (2026-12-21 현경님: mai.neochair.com/procu 와 같은 식. 12-08 CHA 컬러 보정을 대신함)
//
// 엔진 선적량은 1주차 도착 때 예상재고를 (현재고 + 이동중재고 + 생산계획 − 리드타임 소요량)으로 본다.
// 보정은 리드타임 끝까지 창고별로 하루씩 굴린다: 그 날 도착을 더하고, 하루 출고, 재고는 0 밑으로 안 감.
//   도착 = PO 목록(이동중재고·선적계획), 발주(보정)와 같은 규칙(poFix.ts buildArrivals): 도착 주 = ETA + 7일의 월요일.
//   하루 출고 = 엔진과 같음(기준판매량 × 30일 구간 추세, 매뉴얼이면 그 값) → 엔진과 다른 건 도착 시점과 0 바닥뿐.
//   리드타임 소요량 (0 제외) = 재고가 있어서 실제로 나가는 양, 초기 예상재고 (보정) = 리드타임 끝 재고.
// 선적량(보정) = 엔진과 같은 순서(캐파 → WF 합산 → 재배분)로 다시 계산하되, 1주차 도착 때 예상재고만 초기 예상재고 (보정)으로.
//   캐파 단계에서 추세를 줄이면 줄인 추세로 다시 굴린다.

import type { ShipCtx } from "./capacity";
import type { ArrivalMap } from "./poFix";
import type { WhKey } from "./shipCalc";

export type ShipFixRun = {
    /** 리드타임 소요량 (0 제외) */
    sold: number;
    /** 초기 예상재고 (보정) = 리드타임 끝 재고 */
    init: number;
};

/** 한 창고를 리드타임 끝까지 하루씩 굴린다. arrivals = [기준일부터 며칠째, 수량][], trendScale = 캐파 단계의 추세 비율. */
export function rollShipFix(ctx: ShipCtx, oh: number, arrivals: [number, number][], trendScale = 1): ShipFixRun {
    const rate = (d: number) => {
        if (!ctx.trend) return ctx.flatDaily || 0;
        let s = 0;
        for (const g of ctx.trend.segments) {
            if (d < s + g.days) return ctx.trend.baseDaily * (1 + (g.t - 1) * trendScale);
            s += g.days;
        }
        return ctx.trend.baseDaily;
    };
    let stock = oh, sold = 0;
    for (let d = 0; d < ctx.lt; d++) {
        for (const [day, q] of arrivals) if (day === d) stock += q;
        const u = rate(d);
        sold += Math.min(stock, u);
        stock = Math.max(0, stock - u);
    }
    return { sold: Math.round(sold), init: Math.round(stock) };
}

/** computeShipTables 의 proj0Hook. runs 에 행(key)별로 추세 그대로 굴린 결과를 남긴다(화면 칸용). */
export function buildShipFixHook(arrivals: ArrivalMap, runs: Map<string, ShipFixRun>) {
    return (sku: string, wh: WhKey, oh: number, ctx: ShipCtx) => {
        const arr = arrivals.get(`${sku}|${wh}`) ?? [];
        runs.set(`${sku}__${wh}__t2`, rollShipFix(ctx, oh, arr));
        return (trendScale: number) => rollShipFix(ctx, oh, arr, trendScale).init;
    };
}
