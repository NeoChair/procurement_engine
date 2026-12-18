import { NextResponse } from "next/server";
import poBalData from "@/data/po-balance/PO_BAL_261218.json";

/** SKU 별 발주 잔량 (poFix.ts computePoPlan 에서 가용에 더함). */
export type PoBalRow = {
    SKU: string;
    QTY: number;
};

// 발주 잔량 (2026-12-18 현경님): DB 에서 계산하던 식(발주 − 이동중 − 선적계획)이 잘못된 게 있어서,
//   구매팀에게 받은 엑셀 값을 그대로 쓴다. 1월_예상출고량_261218.xlsx Sheet2 의 Full SKU · 합계(27W2~27W4).
//   스냅샷(gathDe)과 상관없이 같은 값. 새 파일을 받으면 src/data/po-balance/ 에 JSON 을 바꿔 넣는다.
//   예전 DB 식은 git 이력(fe8a792)에 있음.
export async function GET() {
    return NextResponse.json({ success: true, data: poBalData as PoBalRow[] });
}
