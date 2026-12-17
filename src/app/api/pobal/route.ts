import { getDb } from "@/lib/db";
import { NextRequest, NextResponse } from "next/server";
import sql from "mssql";

/** SKU 별 발주 잔량 재료. 잔량 = MAX(0, ORD − IT − PL) (poFix.ts computePoPlan). */
export type PoBalRow = {
    SKU: string;
    /** 발주 (2월 발주부터) */
    ORD: number;
    /** 이동중 (4월 출발부터, 그 스냅샷까지 잡힌 것) */
    IT: number;
    /** 선적계획 (그 스냅샷) */
    PL: number;
};

// 발주 잔량 (2026-12-17 현경님, mai.neochair.com/procu 와 같은 식 — HGDW nscope/page_sql.py PO_BAL_SQL):
//   발주는 생산 자재를 잡아 두는 것이라 아직 선적계획·이동중으로 안 넘어간 발주도 가용.
//   잔량 = 발주 (2월 발주부터) − 이동중 (4월 출발부터) − 선적계획 (그 스냅샷), SKU 별로 뭉뚱그려 뺌 (발주·선적 짝 안 지음).
//   발주 TB_PCHS_ORD: 발주월 = 고객 PO 이름의 달 (다인님: 올해 PO 이름 = 발주월, HR-NEO26-FEB = 2월 발주·4월 선적).
//     이름 달이 주문일보다 6달 넘게 뒤면 전년 (HR-NEO26-DEC-NYX 26-02-04 입력 = 25년 12월).
//     이름에 달이 없는 PO(링싱 배정 = 그때 선적 부족분 추가)는 주문일 4월부터만. 스냅샷 날짜 뒤 주문은 뺌.
//   이동중 TB_INTRANSIT_STOCK_DAIL: 그 스냅샷까지 잡힌 PO·SKU·창고 한 줄씩(마지막 수량), 출발 = ETD 없으면 처음 잡힌 날. WHS- 는 창고 간 이동이라 뺌.
//   선적계획 TB_SHIPPING_PLAN_STOCK: 그 스냅샷 것만 (지난 계획은 주차가 바뀌면 PO 번호가 새로 붙어 두 번 세게 됨). 이동중에 있는 PO·SKU·창고는 이동중으로.
const BAL_QUERY = `
    DECLARE @g nvarchar(10) = COALESCE(@gathDe, (SELECT MAX(GATH_DE) FROM [HGBC].[RPA].[TB_SHIPPING_PLAN_STOCK]));
    DECLARE @d date = CONVERT(date, LEFT(@g, 8), 112);
    WITH o0 AS (
        SELECT o.SKU AS sku, o.QTY AS qty, TRY_CONVERT(date, NULLIF(LEFT(o.ORD_DT, 10), '')) AS ord_dt, UPPER(ISNULL(o.CSTM_PO_NO, '')) AS u
        FROM [HGBC].[RPA].[TB_PCHS_ORD] o
    ),
    o1 AS (
        SELECT o0.sku, o0.qty, o0.ord_dt, nm.mon0
        FROM o0
        OUTER APPLY (   -- 고객 PO 에서 '<두 자리 년>-<달 줄임말>' 이 처음 나오는 곳
            SELECT TOP 1 DATEFROMPARTS(2000 + CAST(SUBSTRING(o0.u, x.p - 2, 2) AS int), mm.n, 1) AS mon0
            FROM (VALUES ('JAN',1),('FEB',2),('MAR',3),('APR',4),('MAY',5),('JUN',6),('JUL',7),('AUG',8),('SEP',9),('OCT',10),('NOV',11),('DEC',12)) mm(m, n)
            CROSS APPLY (SELECT CHARINDEX('-' + mm.m, o0.u) AS p) x
            WHERE x.p > 2 AND SUBSTRING(o0.u, x.p - 2, 2) LIKE '[0-9][0-9]' AND SUBSTRING(o0.u, x.p + 4, 1) IN ('-', '')
            ORDER BY x.p
        ) nm
    ),
    od AS (
        SELECT sku, SUM(qty) AS q FROM o1
        WHERE (ord_dt IS NULL OR ord_dt <= @d)
          AND CASE WHEN mon0 IS NULL THEN CASE WHEN ord_dt >= '2026-04-01' THEN 1 ELSE 0 END
                   WHEN (CASE WHEN ord_dt IS NOT NULL AND mon0 > DATEADD(month, 6, ord_dt) THEN DATEADD(year, -1, mon0) ELSE mon0 END) >= '2026-02-01' THEN 1
                   ELSE 0 END = 1
        GROUP BY sku
    ),
    t0 AS (
        SELECT s.PO_NO, s.ITM_ID, s.WRHS_NM, s.QTY, s.ETD,
               MIN(CONVERT(date, LEFT(s.GATH_DE, 8), 112)) OVER (PARTITION BY s.PO_NO, s.ITM_ID, s.WRHS_NM) AS first_dt,
               ROW_NUMBER() OVER (PARTITION BY s.PO_NO, s.ITM_ID, s.WRHS_NM ORDER BY s.GATH_DE DESC) AS rn
        FROM [HGBC].[RPA].[TB_INTRANSIT_STOCK_DAIL] s
        WHERE s.GATH_DE <= @g AND s.PO_NO IS NOT NULL AND s.PO_NO <> '' AND s.PO_NO NOT LIKE 'WHS-%'
    ),
    tr AS (SELECT *, COALESCE(TRY_CONVERT(date, NULLIF(LEFT(ETD, 10), '')), first_dt) AS dep FROM t0 WHERE rn = 1),
    it AS (SELECT ITM_ID AS sku, SUM(QTY) AS q FROM tr WHERE dep >= '2026-04-01' GROUP BY ITM_ID),
    pl AS (
        SELECT p.ITM_ID AS sku, SUM(p.QTY) AS q
        FROM [HGBC].[RPA].[TB_SHIPPING_PLAN_STOCK] p
        WHERE p.GATH_DE = @g AND p.PO_NO IS NOT NULL AND p.PO_NO <> '' AND p.PO_NO NOT LIKE 'WHS-%'
          AND NOT EXISTS (SELECT 1 FROM tr WHERE tr.PO_NO = p.PO_NO AND tr.ITM_ID = p.ITM_ID AND tr.WRHS_NM = p.WRHS_CD)
        GROUP BY p.ITM_ID
    )
    SELECT COALESCE(od.sku, it.sku, pl.sku) AS SKU, COALESCE(od.q, 0) AS ORD, COALESCE(it.q, 0) AS IT, COALESCE(pl.q, 0) AS PL
    FROM od FULL JOIN it ON it.sku = od.sku FULL JOIN pl ON pl.sku = COALESCE(od.sku, it.sku)
`;

export async function GET(request: NextRequest) {
    try {
        const gathDeParam = request.nextUrl.searchParams.get("gathDe");
        const gathDe = gathDeParam && /^\d{8}(AM|PM)$/.test(gathDeParam) ? gathDeParam : null;
        const db = await getDb();
        const result = await db.request().input("gathDe", sql.NVarChar, gathDe).query<PoBalRow>(BAL_QUERY);
        return NextResponse.json({ success: true, data: result.recordset });
    } catch (err) {
        console.error("발주 잔량 조회 오류:", err);
        return NextResponse.json({ success: false, error: String(err) }, { status: 500 });
    }
}
