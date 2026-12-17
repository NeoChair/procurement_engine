"use client";

import { useMemo } from "react";
import { baseDateFromGathDe } from "@/lib/snapshot";
import DataTable, { type DataTableColumn } from "@/components/dataTable";
import type { FilterState } from "@/components/sidebarFilters";
import { computePoCalc } from "@/lib/calc/poCalc";
import { buildArrivals, computePoPlan, type PoPlanRow } from "@/lib/calc/poFix";
import { useSalesSummary, useForecastMap, usePoManage, usePoBal, EMPTY_SUMMARY } from "@/lib/queries";
import { useLang } from "@/lib/i18n";

type DisplayRow = PoPlanRow;
type T = (ko: string, en: string) => string;

function n(v: number | undefined) { return (v ?? 0).toLocaleString(); }

/** 캐파로 줄인 달만: "1개월 보유 23일 · 2개월 보유 30일" (1개월 = 보정) */
function capNote(r: DisplayRow, t: T): string {
    return [r.fix.label, ...r.monthLabels]
        .map((l, i) => l ? `${i + 1}${t("개월", "M")} ${l}` : "")
        .filter(Boolean).join(" · ");
}

function buildColumns(logicMode: FilterState["logicMode"], t: T): DataTableColumn<DisplayRow>[] {
    const columns: DataTableColumn<DisplayRow>[] = [
        { key: "SKU",     label: "SKU",              align: "left",  getValue: r => r.sku },
        { key: "FACTORY", label: t("제작공장", "Factory"),align: "left",  getValue: r => r.factory },
    ];

    columns.push(
        { key: "OH",      label: t("현재고", "On-Hand"),align: "right", getValue: r => r.oh ?? 0,       render: r => n(r.oh) },
        { key: "IT",      label: t("이동중재고", "In-Transit"),align: "right", getValue: r => r.it ?? 0,       render: r => n(r.it) },
        { key: "SP",      label: t("생산계획", "Stuffing Plan"),align: "right", getValue: r => r.shipPlan ?? 0, render: r => n(r.shipPlan) },
        // 발주 잔량 (12-17 현경님): 발주 (2월 발주~) − 이동중 (4월 출발~) − 선적계획 (이 스냅샷), 0 바닥 (/api/pobal)
        { key: "BAL",     label: t("발주 잔량", "Open PO Balance"), align: "right", getValue: r => r.poBal ?? 0, render: r => n(r.poBal) },
        { key: "DAILY",   label: t("120일 이후 예상 판매량", "Daily Forecast Sales after 120 Days"), align: "right", getValue: r => r.manualDaily ?? r.daily ?? 0, render: r => n(r.manualDaily ?? r.daily) },
        // 엔진 칸(120일치 예상판매량·45일치 필요재고·예상재고 (기간 뒤)·발주량 (1개월))은 숨김 — 발주 = 보정만 (12-17 현경님)
        { key: "PRED120", label: t("120일치 예상판매량", "120-Day Forecast Sales"), align: "right", getValue: r => r.poPred120 ?? 0, render: r => n(r.poPred120), hiddenInView: true },
        // 보정 칸: 창고별로 하루씩 굴림, 도착일·재고 0 바닥 (poFix.ts 주석)
        {
            key: "PRED120_FIX", label: t("예상판매량 (0 제외)", "Forecast Sales (Excl. Stock-out)"), align: "right",
            getValue: r => r.fix.sold, render: r => n(r.fix.sold),
        },
        { key: "NEED45",  label: t("45일치 필요재고", "45-Day Required Stock"),align: "right", getValue: r => r.need45d ?? 0,  render: r => n(r.need45d), hiddenInView: true },
        { key: "NEED45_FIX", label: t("필요재고 (보정)", "Required Stock (Fix)"), align: "right", getValue: r => r.fix.need, render: r => n(r.fix.need) },
        { key: "PROJ",    label: t("예상재고 (기간 뒤)", "Projected Stock (End of Period)"), align: "right", getValue: r => Math.max(0, r.projected120d), render: r => n(Math.max(0, r.projected120d)), hiddenInView: true },
        {
            // 보정 끝 재고 + 발주 잔량
            key: "PROJ_FIX", label: t("예상재고 (보정)", "Projected Stock (Fix)"), align: "right",
            getValue: r => r.fix.end, render: r => n(r.fix.end),
        },
        {
            key: "FINAL_PO", label: t("발주량 (1개월)", "Purchase Order Qty (Month 1)"), align: "right",
            getValue: r => r.finalPoQty ?? 0,
            render: r => n(r.finalPoQty),
            hiddenInView: true,
        },
        {
            key: "FINAL_PO_FIX", label: t("발주량 (보정)", "Purchase Order Qty (Fix)"), align: "right",
            getValue: r => r.fix.order, render: r => n(r.fix.order),
            cellClassName: r => r.fix.order > 0 ? "!bg-[#ffe0e0] text-[#c62828] font-semibold" : "bg-inherit",
        },
        { key: "PO_M2", label: t("발주량 (2개월)", "Purchase Order Qty (Month 2)"), align: "right", getValue: r => r.month2, render: r => n(r.month2) },
        { key: "PO_M3", label: t("발주량 (3개월)", "Purchase Order Qty (Month 3)"), align: "right", getValue: r => r.month3, render: r => n(r.month3) },
    );

    const manual = logicMode === "manual" || logicMode === "default_manual";
    columns.push({
        key: "MANUAL_FLAG", label: t("비고", "Note"), align: "left",
        getValue: r => [manual && r.usingManual ? t("매뉴얼", "Manual") : "", capNote(r, t)].filter(Boolean).join(" · "),
        render: r => [manual && r.usingManual ? `ℹ️ ${t("매뉴얼", "Manual")}` : "", capNote(r, t)].filter(Boolean).join(" · "),
        cellClassName: r => capNote(r, t) ? "text-[#e65100] font-semibold" : "bg-inherit",
    });

    return columns;
}

export default function PoTable2({ filters }: { filters: FilterState }) {
    const { t } = useLang();
    const summaryQuery = useSalesSummary(filters.gathDe);
    const poManageQuery = usePoManage(filters.gathDe);
    const poBalQuery = usePoBal(filters.gathDe);
    const forecastMap = useForecastMap();
    const { data: rows, shipRatio84d, trendMedians, trendMediansByWh } = summaryQuery.data ?? EMPTY_SUMMARY;
    const loading = summaryQuery.isPending || poBalQuery.isPending;
    const error = summaryQuery.error?.message ?? null;

    const arrivals = useMemo(() => {
        const d = poManageQuery.data;
        return d ? buildArrivals(d.intransit, d.plan, baseDateFromGathDe(filters.gathDe)) : null;
    }, [poManageQuery.data, filters.gathDe]);

    const poBal = poBalQuery.data;

    // 캐파는 필터와 상관없이 전체 SKU 로 맞춘 뒤, 화면에서만 거른다.
    const plan = useMemo(() => computePoPlan({
        rows, logicMode: filters.logicMode, shipRatio84d, forecastMap, trendMedians, trendMediansByWh,
        baseDate: baseDateFromGathDe(filters.gathDe), capacity: filters.capacity, arrivals, poBal: poBal ?? {}, t,
    }), [rows, filters.logicMode, filters.gathDe, filters.capacity, shipRatio84d, forecastMap, trendMedians, trendMediansByWh, arrivals, poBal, t]);

    const displayRows = useMemo<DisplayRow[]>(() => {
        let out = plan.rows;
        if (filters.skuQuery) {
            const q = filters.skuQuery.toUpperCase();
            out = out.filter(r => r.sku.toUpperCase().includes(q));
        }
        if (filters.factory.length > 0) {
            out = out.filter(r => filters.factory.includes(r.factory));
        }
        if (filters.warehouse.length > 0) {
            // 창고 필터는 기존처럼 발주 계산 행의 창고로 거른다.
            const calc = computePoCalc(rows, filters.logicMode, shipRatio84d, forecastMap, trendMedians, baseDateFromGathDe(filters.gathDe));
            const keep = new Set(calc.filter(r => filters.warehouse.includes(r.wh)).map(r => r.sku));
            out = out.filter(r => keep.has(r.sku));
        }
        return [...out].sort((a, b) => a.sku.localeCompare(b.sku));
    }, [plan, rows, filters, shipRatio84d, forecastMap, trendMedians]);

    const columns = useMemo(() => buildColumns(filters.logicMode, t), [filters.logicMode, t]);

    if (loading) return <div className="px-2 py-4 text-gray-500">{t("불러오는 중...", "Loading...")}</div>;
    if (error) return <div className="px-2 py-4 text-red-500">{t("오류", "Error")}: {error}</div>;

    return (
        <div className="w-full px-2 py-4">
            {poBalQuery.error && (
                <div className="mb-4 rounded-md bg-[#fff8e1] px-4 py-3 text-sm font-semibold text-[#f57f17]">
                    ⚠️ {t("발주 잔량을 못 불러와 잔량 0 으로 계산했습니다", "Could not load open PO balance — computed with 0")}: {poBalQuery.error.message}
                </div>
            )}
            {poManageQuery.error && (
                <div className="mb-4 rounded-md bg-[#fff8e1] px-4 py-3 text-sm font-semibold text-[#f57f17]">
                    ⚠️ {t("PO 목록을 못 불러와 보정 칸은 엔진 값 그대로입니다", "Could not load the PO list — fix columns show engine values")}: {poManageQuery.error.message}
                </div>
            )}
            <DataTable
                columns={columns}
                rows={displayRows}
                rowKey={r => r.sku}
                fileName={t("발주_Table2", "PurchaseOrder_Table2")}
                defaultSort={(a, b) => {
                    if (a.poQty !== b.poQty) return b.poQty - a.poQty;   // 발주량 (보정) 큰 순
                    return a.sku.localeCompare(b.sku);
                }}
            />
        </div>
    );
}
