"use client";

import { useEffect, useMemo, useState } from "react";
import { baseDateFromGathDe } from "@/lib/snapshot";
import mainSkuData from "@/data/sku-master/MAIN_SKU_260211.json";
import DataTable, { type DataTableColumn } from "@/components/dataTable";
import type { FilterState } from "@/components/sidebarFilters";
import { computeShipTables, type Ship2Row } from "@/lib/calc/shipCalc";
import type { CapReportRow } from "@/lib/calc/capacity";
import type { CapOverRow } from "@/lib/calc/shipCalc";
import { useSalesSummary, useForecastMap, usePoManage, EMPTY_SUMMARY } from "@/lib/queries";
import { isWhOn, isSkuListed } from "@/lib/calc/skuRules";
import { buildArrivals } from "@/lib/calc/poFix";
import { buildShipFixHook, type ShipFixRun } from "@/lib/calc/shipFix";
import type { ModelShare } from "@/lib/calc/modelShare";
import type { RatioWh } from "@/lib/calc/rebalance";
import { useLang } from "@/lib/i18n";

type MainSkuRecord = { SKU: string; IsOn: string; Factory: string };

function n(v: number | undefined): string { return (v ?? 0).toLocaleString(); }
function nd(v: number | undefined): string {
    return (v ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function pct(v: number | null | undefined): string {
    return v == null ? "-" : `${(v * 100).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

// getValue는 컬럼 정렬뿐 아니라 CSV 다운로드 값으로도 그대로 쓰이므로, 이모지 없는 텍스트를 반환해야
// 엑셀에서 숫자(정렬용 코드)나 깨진 이모지 대신 "Red/Yellow/Green"이 그대로 찍힌다.
// dsiStatus가 null(현재고·이동중재고·판매량 전부 0인 죽은 조합)이면 빈칸으로 둔다.
type DsiStatus = Ship2Row["dsiStatus"];
const DSI_STATUS_TEXT: Record<NonNullable<DsiStatus>, string> = { red: "Red", yellow: "Yellow", green: "Green" };
const DSI_STATUS_LABEL: Record<NonNullable<DsiStatus>, string> = { red: "🔴 Red", yellow: "🟡 Yellow", green: "🟢 Green" };
const DSI_STATUS_CLASS: Record<NonNullable<DsiStatus>, string> = {
    red: "!bg-[#ffe0e0] text-[#c62828] font-semibold",
    yellow: "!bg-[#fff8e1] text-[#f57f17] font-semibold",
    green: "!bg-[#e8f5e9] text-[#2e7d32] font-semibold",
};
// 다운로드하는 xlsx에서 Status 셀만 칠할 배경/글자색(엑셀 기본 "빨강/노랑/녹색 텍스트" 조건부서식 팔레트와 동일).
const DSI_STATUS_FILL: Record<NonNullable<DsiStatus>, string> = {
    red: "FFC7CE",
    yellow: "FFEB9C",
    green: "C6EFCE",
};
const DSI_STATUS_FONT: Record<NonNullable<DsiStatus>, string> = {
    red: "9C0006",
    yellow: "9C6500",
    green: "006100",
};
// MAIN_SKU에서 이 창고가 FALSE(선적 안 하는 창고)인 행의 Status 표시.
const STATUS_OFF_TEXT = "Grey";
const STATUS_OFF_LABEL = "⚫ Grey";
const STATUS_OFF_CLASS = "!bg-gray-200 text-gray-600 font-semibold";
const STATUS_OFF_FILL = "D9D9D9";
const STATUS_OFF_FONT = "595959";

/** 화면에서 사람이 직접 고칠 수 있는 필드. SKU+창고(row.key)별로 필드 단위 오버라이드를 둔다.
 *  세션 임시 상태일 뿐 서버/DB에는 저장하지 않는다 — 새로고침하면 사라진다. */
type WeekField = "shipQty" | "week2" | "week3" | "week4" | "week5";
type RowOverride = Partial<Record<WeekField, number>>;
const WEEK_FIELDS: WeekField[] = ["shipQty", "week2", "week3", "week4", "week5"];

/** rollMultiWeek(shipCalc.ts)과 동일한 롤링 계산을, 사람이 고친 주차를 반영해서 다시 굴린다.
 *  각 주차는 "바로 앞 주차의 실제 값(오버라이드가 있으면 그 값, 없으면 계산값) + 그 시점 예상재고"만
 *  참조하므로, 어느 주차를 고치든 그 뒤 주차들은 자동으로 새 값을 반영해서 이어진다 — xlsx로 내려받을 때
 *  쓰는 수식 체인과 동일한 규칙. proj[0]=리드타임 지난 시점 초기 예상재고, proj[1..3]=2~4주차 이후 예상재고
 *  (도움 컬럼 캐시값으로 쓰인다). overridden은 그 필드를 "사람이 직접" 고쳤는지 여부(화면 강조용). */
function computeEffective(r: Ship2Row, ov: RowOverride | undefined) {
    const daily = r.manualDaily ?? r.daily ?? 0;
    // 리드타임 소요량은 엔진(shipCalc)이 계산한 predPeriod를 그대로 쓴다 — 1주차 선적량과 같은 기준이어야
    // 1주차↔2~5주차가 이어진다(daily×lt로 다시 계산하면 추세 구간별 합산과 달라져서 어긋남).
    const predPeriod = r.predPeriod ?? 0;
    const avail = (r.oh ?? 0) + (r.it ?? 0) + (r.shipPlan ?? 0);
    const need28 = r.need28d ?? 0;
    // MAIN_SKU에서 이 창고가 FALSE면 2~5주차 계산값도 0(사람이 직접 입력한 값은 그대로 존중).
    // WF 합산 SKU에서 WF로 넘긴 창고 행도 2~5주차를 다시 굴리지 않고 0으로 둔다.
    const whOn = isWhOn(r.sku, r.wh) && r.wfMerged !== "from";
    const computedBase: Record<WeekField, number> = {
        shipQty: r.shipQty ?? 0, week2: r.week2 ?? 0, week3: r.week3 ?? 0, week4: r.week4 ?? 0, week5: r.week5 ?? 0,
    };

    const values = {} as Record<WeekField, number>;
    const overridden = {} as Record<WeekField, boolean>;
    const proj: number[] = [Math.max(0, avail - predPeriod)];

    let prevProjected = proj[0];
    let prevShip = 0;
    // 앞 주차를 사람이 고치지 않았으면 엔진 값을 그대로 쓴다 — 엔진 값엔 캐파 줄임이 들어 있어서
    // 여기서 다시 굴리면 캐파가 풀린다. (캐파가 없으면 엔진 값과 다시 굴린 값은 같다.)
    let editedBefore = false;
    WEEK_FIELDS.forEach((f, i) => {
        let computed: number;
        if (i === 0) {
            computed = computedBase.shipQty;
        } else {
            const projectedThisWeek = prevProjected + prevShip - daily * 7;
            computed = !editedBefore
                ? computedBase[f]
                : whOn ? Math.round(Math.min(Math.max(0, need28 - projectedThisWeek), Math.max(0, need28))) : 0;
            prevProjected = Math.max(0, projectedThisWeek);
            proj.push(prevProjected);
        }
        const overrideVal = ov?.[f];
        const effective = overrideVal ?? computed;
        values[f] = effective;
        overridden[f] = overrideVal != null;
        if (overrideVal != null) editedBefore = true;
        prevShip = effective;
    });

    return { values, overridden, proj };
}


/** 사람이 직접 고친 셀 표시(볼드+회색). 상태색(빨강 선적량 강조, Status 등)보다 우선한다 —
 *  "이 숫자는 자동계산이 아니라 내가 입력한 값"이라는 게 더 중요한 정보라서. */
const OVERRIDE_CLASS = "!bg-gray-200 text-gray-900 font-bold";

function buildShip2Columns(
    logicMode: FilterState["logicMode"],
    rebalance: boolean,
    overrides: Record<string, RowOverride>,
    onEdit: (key: string, field: WeekField, value: number | null) => void,
    t: (ko: string, en: string) => string,
    shipQtyFix: Map<string, number>,
    modelShare84d: ModelShare,
    fixRuns: Map<string, ShipFixRun>,
): DataTableColumn<Ship2Row>[] {
    // 보정 칸 값 (PO 목록을 못 불러와 보정을 못 하면 엔진 값)
    const initProj = (r: Ship2Row) => Math.max(0, (r.oh ?? 0) + (r.it ?? 0) + (r.shipPlan ?? 0) - (r.predPeriod ?? 0));
    const fixSold = (r: Ship2Row) => fixRuns.get(r.key)?.sold ?? r.predPeriod ?? 0;
    const fixInit = (r: Ship2Row) => fixRuns.get(r.key)?.init ?? initProj(r);
    function weekColumn(field: WeekField, label: string): DataTableColumn<Ship2Row> {
        return {
            key: field.toUpperCase(),
            label,
            align: "right",
            getValue: r => computeEffective(r, overrides[r.key]).values[field],
            render: r => n(computeEffective(r, overrides[r.key]).values[field]),
            cellClassName: r => {
                const { values, overridden } = computeEffective(r, overrides[r.key]);
                if (overridden[field]) return OVERRIDE_CLASS;
                if (field === "shipQty") return values.shipQty > 0 ? "!bg-[#ffe0e0] text-[#c62828] font-semibold" : "bg-inherit";
                return "bg-inherit";
            },
            editable: () => true,
            onEdit: (r, value) => onEdit(r.key, field, value),
        };
    }

    // xlsx 수식은 열 문자로 다른 컬럼을 참조한다. 컬럼을 추가해도 수식이 안 깨지도록 열 문자는 컬럼 key로 찾는다
    // (아래 columns를 다 만든 뒤 colLetter를 채운다 — 수식은 다운로드할 때 불리므로 그때는 이미 채워져 있다).
    const colLetter: Record<string, string> = {};
    const c = (key: string, row: number) => `${colLetter[key]}${row}`;

    const columns: DataTableColumn<Ship2Row>[] = [
        { key: "SKU",      label: "SKU",              align: "left",  getValue: r => r.sku },
        { key: "FACTORY",  label: t("제작공장", "Factory"),align: "left",  getValue: r => r.factory },
        { key: "WH",       label: t("창고", "Warehouse"),align: "left",  getValue: r => r.wh },
        { key: "ACTUAL_RATIO", label: t("출고 비율(창고별)", "Outbound Ratio (by WH)"), align: "right", getValue: r => r.actualRatio ?? 0, render: r => pct(r.actualRatio) },
        // 출고 비율(모델별): 같은 창고·같은 모델(SKU 앞 3마디 + 마디 수) 안에서 이 컬러가 최근 84일 출고량의 몇 %인지. 창고마다 모델 합이 100%.
        {
            key: "MODEL_RATIO", label: t("출고 비율(모델별)", "Outbound Ratio (by Model)"), align: "right",
            getValue: r => modelShare84d[r.sku]?.[r.wh as RatioWh] ?? 0,
            render: r => pct(modelShare84d[r.sku]?.[r.wh as RatioWh]),
        },
        { key: "OH",       label: t("현재고", "On-Hand"),align: "right", getValue: r => r.oh ?? 0,        render: r => n(r.oh) },
        { key: "IT",       label: t("이동중재고", "In-Transit"),align: "right", getValue: r => r.it ?? 0,        render: r => n(r.it) },
        { key: "SP",       label: t("생산계획수량", "Stuffing Plan"),align: "right", getValue: r => r.shipPlan ?? 0,  render: r => n(r.shipPlan) },
        { key: "DAILY",    label: t("1일치 예상출고량", "Daily Forecast Outbound"),align: "right", getValue: r => r.manualDaily ?? r.daily ?? 0, render: r => nd(r.manualDaily ?? r.daily) },
        { key: "NEED28",   label: t("28일치 예상출고량", "28-Day Forecast Outbound"), align: "right", getValue: r => r.need28d ?? 0,   render: r => n(r.need28d) },
        // 리드타임 기간 동안 예상 소요량(엔진 predPeriod). 1주차 선적량과 엑셀 초기 예상재고가 모두 이 값을 쓴다.
        {
            key: "PRED_PERIOD", label: t("리드타임 소요량", "Lead-Time Demand"), align: "right",
            getValue: r => r.predPeriod ?? 0, render: r => n(r.predPeriod),
        },
        // 리드타임 소요량 (0 제외): 도착 시점을 따져 하루씩 굴릴 때 재고가 있어서 실제로 나가는 양 (shipFix.ts)
        {
            key: "PRED_PERIOD_FIX", label: t("리드타임 소요량 (0 제외)", "Lead-Time Demand (excl. stockout)"), align: "right",
            getValue: fixSold, render: r => n(fixSold(r)),
            cellClassName: r => fixSold(r) < (r.predPeriod ?? 0) - 1 ? "!bg-[#fff0e0] text-[#c2540a] font-semibold" : "bg-inherit",
        },
        // 1주차 선적량 = MIN(MAX(0, 28일치 − (가용재고 − 리드타임 소요량)), 28일치).
        // 재배분(Rebalance)이 켜져 있으면 재배분 결과라서 수식으로 재현할 수 없으므로 값 그대로 둔다.
        {
            ...weekColumn("shipQty", t("선적량", "Shipping Plan Qty")), key: "SHIP_QTY",
            getFormula: (r, row) => (rebalance || r.capAdjusted || computeEffective(r, overrides[r.key]).overridden.shipQty || !isWhOn(r.sku, r.wh) || r.wfMerged)
                ? undefined
                : `=ROUND(MIN(MAX(0,${c("NEED28", row)}-((${c("OH", row)}+${c("IT", row)}+${c("SP", row)})-${c("PRED_PERIOD", row)})),MAX(0,${c("NEED28", row)})),0)`,
        },
        // 1주차 선적량을 도착 때 예상재고 = 초기 예상재고 (보정)으로 다시 계산한 값 (shipFix.ts, mai 와 같음).
        // 선적량과 나란히 비교하려고 바로 옆에 둔다. 원래 선적량과 다르면 파랑(늘어남)/주황(줄어듦).
        {
            key: "SHIP_QTY_FIX", label: t("선적량(보정)", "Shipping Plan Qty (Adjusted)"), align: "right",
            getValue: r => shipQtyFix.get(r.key) ?? r.shipQty,
            render: r => n(shipQtyFix.get(r.key) ?? r.shipQty),
            cellClassName: r => {
                const v = shipQtyFix.get(r.key) ?? r.shipQty;
                return v > r.shipQty ? "!bg-[#e3f2fd] text-[#1565c0] font-semibold" : v < r.shipQty ? "!bg-[#fff0e0] text-[#c2540a] font-semibold" : "bg-inherit";
            },
        },
        // -- 초기 예상재고와 아래 숨김 3개(2~4주차 이후 예상재고)는 xlsx 다운로드에서 2~5주차 선적량을 살아있는 수식으로 재현하기 위한 도움 컬럼.
        // 숨김 컬럼끼리 나란히 붙으면 ExcelJS 저장 버그로 뒤엣것의 숨김이 풀리므로, 항상 보이는 week 컬럼을 사이에 둔다. --
        {
            key: "INIT_PROJ", label: t("초기 예상재고", "Initial Projected Stock"),
            getValue: r => computeEffective(r, overrides[r.key]).proj[0],
            getFormula: (_r, row) => `=MAX(0,(${c("OH", row)}+${c("IT", row)}+${c("SP", row)})-${c("PRED_PERIOD", row)})`,
        },
        // 초기 예상재고 (보정) = 도착 시점·재고 0 바닥으로 리드타임 끝까지 굴린 끝 재고 (shipFix.ts). 선적량(보정)의 1주차 도착 때 예상재고.
        {
            key: "INIT_PROJ_FIX", label: t("초기 예상재고 (보정)", "Initial Projected Stock (Adjusted)"), align: "right",
            getValue: fixInit, render: r => n(fixInit(r)),
            cellClassName: r => fixInit(r) > initProj(r) ? "!bg-[#e3f2fd] text-[#1565c0] font-semibold" : fixInit(r) < initProj(r) ? "!bg-[#fff0e0] text-[#c2540a] font-semibold" : "bg-inherit",
        },
        {
            ...weekColumn("week2", t("선적량 2주", "Shipping Plan Qty Week 2")), key: "WEEK2",
            getFormula: (r, row) => (r.capAdjusted || computeEffective(r, overrides[r.key]).overridden.week2 || !isWhOn(r.sku, r.wh) || r.wfMerged)
                ? undefined
                : `=ROUND(MIN(MAX(0,${c("NEED28", row)}-(${c("INIT_PROJ", row)}+${c("SHIP_QTY", row)}-${c("DAILY", row)}*7)),MAX(0,${c("NEED28", row)})),0)`,
        },
        {
            key: "PROJ_W2", label: t("2주차 이후 예상재고", "Projected Stock after Week 2"), hiddenInView: true,
            getValue: r => computeEffective(r, overrides[r.key]).proj[1],
            getFormula: (_r, row) => `=MAX(0,${c("INIT_PROJ", row)}+${c("SHIP_QTY", row)}-${c("DAILY", row)}*7)`,
        },
        {
            ...weekColumn("week3", t("선적량 3주", "Shipping Plan Qty Week 3")), key: "WEEK3",
            getFormula: (r, row) => (r.capAdjusted || computeEffective(r, overrides[r.key]).overridden.week3 || !isWhOn(r.sku, r.wh) || r.wfMerged)
                ? undefined
                : `=ROUND(MIN(MAX(0,${c("NEED28", row)}-(${c("PROJ_W2", row)}+${c("WEEK2", row)}-${c("DAILY", row)}*7)),MAX(0,${c("NEED28", row)})),0)`,
        },
        {
            key: "PROJ_W3", label: t("3주차 이후 예상재고", "Projected Stock after Week 3"), hiddenInView: true,
            getValue: r => computeEffective(r, overrides[r.key]).proj[2],
            getFormula: (_r, row) => `=MAX(0,${c("PROJ_W2", row)}+${c("WEEK2", row)}-${c("DAILY", row)}*7)`,
        },
        {
            ...weekColumn("week4", t("선적량 4주", "Shipping Plan Qty Week 4")), key: "WEEK4",
            getFormula: (r, row) => (r.capAdjusted || computeEffective(r, overrides[r.key]).overridden.week4 || !isWhOn(r.sku, r.wh) || r.wfMerged)
                ? undefined
                : `=ROUND(MIN(MAX(0,${c("NEED28", row)}-(${c("PROJ_W3", row)}+${c("WEEK3", row)}-${c("DAILY", row)}*7)),MAX(0,${c("NEED28", row)})),0)`,
        },
        {
            key: "PROJ_W4", label: t("4주차 이후 예상재고", "Projected Stock after Week 4"), hiddenInView: true,
            getValue: r => computeEffective(r, overrides[r.key]).proj[3],
            getFormula: (_r, row) => `=MAX(0,${c("PROJ_W3", row)}+${c("WEEK3", row)}-${c("DAILY", row)}*7)`,
        },
        {
            ...weekColumn("week5", t("선적량 5주", "Shipping Plan Qty Week 5")), key: "WEEK5",
            getFormula: (r, row) => (r.capAdjusted || computeEffective(r, overrides[r.key]).overridden.week5 || !isWhOn(r.sku, r.wh) || r.wfMerged)
                ? undefined
                : `=ROUND(MIN(MAX(0,${c("NEED28", row)}-(${c("PROJ_W4", row)}+${c("WEEK4", row)}-${c("DAILY", row)}*7)),MAX(0,${c("NEED28", row)})),0)`,
        },
        {
            // MAIN_SKU에서 이 창고가 FALSE인 행(선적량 0으로 막힌 행)은 재고 상태와 상관없이 Grey로 표시한다.
            key: "STATUS",
            label: "Status",
            align: "left",
            getValue: r => !isWhOn(r.sku, r.wh) ? STATUS_OFF_TEXT : r.dsiStatus == null ? "" : DSI_STATUS_TEXT[r.dsiStatus],
            render: r => !isWhOn(r.sku, r.wh) ? STATUS_OFF_LABEL : r.dsiStatus == null ? "" : DSI_STATUS_LABEL[r.dsiStatus],
            cellClassName: r => !isWhOn(r.sku, r.wh) ? STATUS_OFF_CLASS : r.dsiStatus == null ? "bg-inherit" : DSI_STATUS_CLASS[r.dsiStatus],
            exportFill: r => !isWhOn(r.sku, r.wh) ? STATUS_OFF_FILL : r.dsiStatus == null ? undefined : DSI_STATUS_FILL[r.dsiStatus],
            exportFontColor: r => !isWhOn(r.sku, r.wh) ? STATUS_OFF_FONT : r.dsiStatus == null ? undefined : DSI_STATUS_FONT[r.dsiStatus],
        },
    ];

    columns.push({
        // 기준판매량에 쓴 식: 7일 중앙값 0이라 평균값 식이 더 커서 쓴 행만 "평균", 나머지는 "중앙값".
        key: "BASE_RULE", label: t("기준", "Base"), align: "left",
        getValue: r => r.avgWins ? t("평균", "Average") : t("중앙값", "Median"),
        cellClassName: r => r.avgWins ? "!bg-[#e3f2fd] text-[#1565c0] font-semibold" : "bg-inherit",
    });
    columns.push({
        // 캐파로 1주차를 줄인 경우만: 줄인 보유 일수, 추세까지 줄였으면 추세 변화.
        key: "CAP_NOTE", label: t("캐파", "Capacity"), align: "left",
        getValue: r => r.capLabels[0] ?? "",
        cellClassName: r => r.capLabels[0] ? "!bg-[#fff3e0] text-[#e65100] font-semibold" : "bg-inherit",
    });

    if (logicMode === "manual" || logicMode === "default_manual") {
        columns.push({ key: "MANUAL_FLAG", label: t("비고", "Note"), align: "left", getValue: r => r.manualDaily != null ? t("매뉴얼", "Manual") : "", render: r => r.manualDaily != null ? `ℹ️ ${t("매뉴얼", "Manual")}` : "" });
    }

    columns.forEach((col, i) => { colLetter[col.key] = excelColLetter(i); });
    return columns;
}

/** 0부터 시작하는 컬럼 번호 → 엑셀 열 문자 (0 → A, 25 → Z, 26 → AA). */
function excelColLetter(i: number): string {
    let s = "";
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
}

function applyFilters<T extends { sku: string; factory: string; wh: string }>(
    rows: T[],
    filters: FilterState,
): T[] {
    let r = rows;
    if (filters.skuQuery) {
        const q = filters.skuQuery.toUpperCase();
        r = r.filter(x => x.sku.toUpperCase().includes(q));
    }
    if (filters.factory.length > 0) r = r.filter(x => filters.factory.includes(x.factory));
    if (filters.warehouse.length > 0) r = r.filter(x => filters.warehouse.includes(x.wh));
    return r;
}

export default function ShipTable2({ filters }: { filters: FilterState }) {
    const { t } = useLang();
    const summaryQuery = useSalesSummary(filters.gathDe);
    const forecastMap = useForecastMap();
    const { data: rows, shipRatio84d, modelShare84d, trendMediansByWh } = summaryQuery.data ?? EMPTY_SUMMARY;
    // 선적량(보정)의 도착 날짜용 PO 목록 (못 불러오면 보정 칸은 엔진 값)
    const poManageQuery = usePoManage(filters.gathDe);
    const loading = summaryQuery.isPending;
    const error = summaryQuery.error?.message ?? null;
    // SKU+창고(row.key)별 사람이 직접 고친 선적량/2~5주차. 세션 임시 상태 — DB에는 저장하지 않는다.
    const [overrides, setOverrides] = useState<Record<string, RowOverride>>({});

    function handleEdit(key: string, field: WeekField, value: number | null) {
        setOverrides(prev => {
            const rowOv = { ...(prev[key] ?? {}) };
            if (value == null || Number.isNaN(value)) delete rowOv[field];
            else rowOv[field] = value;
            const next = { ...prev };
            if (Object.keys(rowOv).length === 0) delete next[key];
            else next[key] = rowOv;
            return next;
        });
    }

    const displayRows = useMemo(() => {
        const skuMeta = new Map<string, { Factory: string; IsOn: string }>(
            (mainSkuData as MainSkuRecord[]).map(r => [r.SKU, r])
        );
        const baseDate = baseDateFromGathDe(filters.gathDe);
        const tables = computeShipTables(rows, skuMeta, filters.logicMode, filters.rebalance, filters.week1AllocMode, shipRatio84d, forecastMap, trendMediansByWh, baseDate,
            { enabled: true, capacity: filters.capacity });
        // 선적량(보정): 같은 조건에 1주차 도착 때 예상재고만 도착 시점·0 바닥으로 굴린 값으로 바꿔 한 번 더 계산한다(shipFix.ts).
        // 캐파·WF 합산·재배분은 기존 규칙 그대로 전체에 적용된다.
        const po = poManageQuery.data;
        const fixRuns = new Map<string, ShipFixRun>();
        let shipQtyFix = new Map<string, number>();
        if (po) {
            const fixTables = computeShipTables(rows, skuMeta, filters.logicMode, filters.rebalance, filters.week1AllocMode, shipRatio84d, forecastMap, trendMediansByWh, baseDate,
                { enabled: true, capacity: filters.capacity }, buildShipFixHook(buildArrivals(po.intransit, po.plan, baseDate), fixRuns));
            shipQtyFix = new Map(fixTables.table2.map(row => [row.key, row.shipQty]));
        }
        // 창고별 FALSE 행도 숨기지 않고 선적량 0으로 보여준다(계산은 shipCalc에서 0 처리).
        // IsOn이 FALSE/false인 SKU는 목록에서 뺀다.
        let r = tables.table2.filter(row => isSkuListed(row.sku));
        r = applyFilters(r, filters);
        // 계산모드/재배분과 무관하게 항상 같은 순서(SKU→창고)로 유지해야, 사용자가 컬럼 정렬 중일 때
        // 동점 행들의 순서가 계산모드 변경만으로 뒤섞이지 않는다. 선적량 큰 순 기본표시는 defaultSort로 처리.
        r = [...r].sort((a, b) => a.sku.localeCompare(b.sku) || a.wh.localeCompare(b.wh));
        return { rows: r, capReport: tables.capReport, capOverByRebalance: tables.capOverByRebalance, shipQtyFix, fixRuns };
    }, [rows, filters, shipRatio84d, poManageQuery.data, forecastMap, trendMediansByWh]);

    const columns = useMemo(
        () => buildShip2Columns(filters.logicMode, filters.rebalance, overrides, handleEdit, t, displayRows.shipQtyFix, modelShare84d, displayRows.fixRuns),
        [filters.logicMode, filters.rebalance, overrides, t, displayRows.shipQtyFix, modelShare84d, displayRows.fixRuns],
    );

    if (loading) return <div className="px-2 py-4 text-gray-500">{t("불러오는 중...", "Loading...")}</div>;
    if (error) return <div className="px-2 py-4 text-red-500">{t("오류", "Error")}: {error}</div>;

    return (
        <div className="w-full px-2 py-4">
            {Object.keys(filters.capacity).length > 0 && (
                <CapacityReport report={displayRows.capReport} overByRebalance={displayRows.capOverByRebalance} />
            )}
            <DataTable
                columns={columns}
                rows={displayRows.rows}
                rowKey={r => r.key}
                fileName={t("선적_Table2", "ShippingPlan_Table2")}
                defaultSort={(a, b) => {
                    if ((a.shipQty > 0) !== (b.shipQty > 0)) return a.shipQty > 0 ? -1 : 1;
                    return b.shipQty - a.shipQty;
                }}
            />
        </div>
    );
}

/** ④ 증감배수까지 빼도 캐파를 넘는 공장·주차, 그리고 재배분(Zero채움)으로 캐파를 넘은 공장을 경고한다
 *  (넘치지 않으면 아무것도 안 보임). */
function CapacityReport({ report, overByRebalance }: { report: CapReportRow[]; overByRebalance: CapOverRow[] }) {
    const { t } = useLang();
    const overs = report.filter(r => r.over);
    if (overs.length === 0 && overByRebalance.length === 0) return null;
    return (
        <>
            {overs.length > 0 && (
                <div className="mb-4 rounded-md bg-[#ffe0e0] px-4 py-3 text-sm font-semibold text-[#c62828]">
                    ⚠️ {t("증감배수까지 빼도 캐파를 넘습니다 — 공장 캐파가 평소 판매도 감당하지 못하는 상황입니다", "Still over capacity after removing the trend multiplier — capacity cannot cover base demand")}:{" "}
                    {overs.map(r => `${r.factory} ${r.week}${t("주", "W")} (${r.shipped.toLocaleString()} / ${r.cap.toLocaleString()})`).join(", ")}
                </div>
            )}
            {overByRebalance.length > 0 && (
                <div className="mb-4 rounded-md bg-[#fff8e1] px-4 py-3 text-sm font-semibold text-[#f57f17]">
                    ⚠️ {t("재배분 Zero채움으로 1주차가 캐파를 넘었습니다", "Rebalancing (zero-fill) pushed week 1 over capacity")}:{" "}
                    {overByRebalance.map(r => `${r.factory} (${r.shipped.toLocaleString()} / ${r.cap.toLocaleString()})`).join(", ")}
                </div>
            )}
        </>
    );
}
