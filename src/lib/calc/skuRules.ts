// SKU 필터(allowed prefix/ghost/drop) + 롤업/병합 — 자리만 잡아둠
import mainSkuData from "@/data/sku-master/MAIN_SKU_260211.json";

/** MAIN_SKU에 창고별 on/off 컬럼이 있는 창고(컬럼명 = 앱 창고 코드). */
const WH_FLAG_COLUMNS = new Set(["CA", "GA", "TX", "NJ"]);

const WH_FLAGS = new Map<string, Record<string, string>>(
    (mainSkuData as Record<string, string>[]).map(r => [r.SKU, r])
);

/** 발주·선적 Table 1/2 목록에서 숨길 IsOn 값(대소문자 무시). */
const HIDDEN_IS_ON = new Set(["FALSE"]);  // KEEP 은 보임 (12-17 현경님)

/** MAIN_SKU의 IsOn이 FALSE(대소문자 무시)이면 false → 발주·선적 테이블 목록에서 빼고,
 *  선적 계산(computeShipTables)에서도 빼서 공장 캐파 합계에 안 들어가게 한다.
 *  마스터에 없는 SKU는 기존처럼 보여준다(true). */
export function isSkuListed(sku: string): boolean {
    const isOn = WH_FLAGS.get(sku)?.IsOn;
    return isOn == null || !HIDDEN_IS_ON.has(isOn.trim().toUpperCase());
}

/** 발주·선적 요약 숫자(필요 SKU·총 수량·정상 SKU)에 셀 SKU: IsOn FALSE·KEEP 은 뺌 (12-17 현경님, mai 와 같게). */
export function isInSummary(sku: string): boolean {
    const isOn = WH_FLAGS.get(sku)?.IsOn?.trim().toUpperCase();
    return isOn !== "FALSE" && isOn !== "KEEP";
}

/** 목록엔 보이지만 선적·발주는 무조건 0, Status Grey (12-17 현경님: MAT-ME-BA, IsOn KEEP).
 *  모든 창고 OFF 로 본다 — mai.neochair.com/procu · HGDW engine.py ZERO_SKU_PREFIXES 와 같음. */
export function isZeroSku(sku: string): boolean {
    return sku.startsWith("MAT-ME-BA");
}

/** MAIN_SKU에서 해당 SKU의 그 창고 값이 "TRUE"일 때만 true.
 *  마스터에 없는 SKU, 창고별 컬럼이 없는 창고(WF 등)는 기존처럼 그대로 보여준다(true). isZeroSku 는 모든 창고 false. */
export function isWhOn(sku: string, wh: string): boolean {
    if (isZeroSku(sku)) return false;
    const rec = WH_FLAGS.get(sku);
    if (!rec || !WH_FLAG_COLUMNS.has(wh) || rec[wh] === undefined) return true;
    return rec[wh].trim().toUpperCase() === "TRUE";
}
