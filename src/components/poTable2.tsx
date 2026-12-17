"use client";

import { useMemo } from "react";
import { baseDateFromGathDe } from "@/lib/snapshot";
import DataTable, { type DataTableColumn } from "@/components/dataTable";
import type { FilterState } from "@/components/sidebarFilters";
import { computePoCalc } from "@/lib/calc/poCalc";
import { buildArrivals, computePoPlan, poLevelDays, type PoPlanRow, type PoCapReportRow } from "@/lib/calc/poFix";
import { useSalesSummary, useForecastMap, usePoManage, EMPTY_SUMMARY } from "@/lib/queries";
import { useLang } from "@/lib/i18n";

type DisplayRow = PoPlanRow;
type T = (ko: string, en: string) => string;

function n(v: number | undefined) { return (v ?? 0).toLocaleString(); }

// 보정 칸 색: 엔진보다 크면 빨강, 작으면 파랑
const UP = "!bg-[#ffe0e0] text-[#c62828] font-semibold";
const DOWN = "!bg-[#e3f2fd] text-[#1565c0] font-semibold";
function upDown(v: number, engine: number, tol = 0): string {
    return v > engine + tol ? UP : v < engine - tol ? DOWN : "bg-inherit";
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
        { key: "DAILY",   label: t("120일 이후 예상 판매량 (TYJ·DMS 90일)", "Daily Forecast Sales after 120 Days (TYJ·DMS: 90 Days)"), align: "right", getValue: r => r.manualDaily ?? r.daily ?? 0, render: r => n(r.manualDaily ?? r.daily) },
        { key: "PRED120", label: t("120일치 예상판매량 (TYJ·DMS 90일)", "120-Day Forecast Sales (TYJ·DMS: 90 Days)"), align: "right", getValue: r => r.poPred120 ?? 0, render: r => n(r.poPred120) },
        // 보정 칸: 창고별로 하루씩 굴림, 도착일·재고 0 바닥 (poFix.ts 주석)
        {
            key: "PRED120_FIX", label: t("예상판매량 (0 제외)", "Forecast Sales (Excl. Stock-out)"), align: "right",
            getValue: r => r.fix.sold, render: r => n(r.fix.sold),
            cellClassName: r => r.fix.none ? "bg-inherit" : upDown(r.fix.sold, r.poPred120, 1),
        },
        { key: "NEED45",  label: t("45일치 필요재고", "45-Day Required Stock"),align: "right", getValue: r => r.need45d ?? 0,  render: r => n(r.need45d) },
        { key: "NEED45_FIX", label: t("필요재고 (보정)", "Required Stock (Fix)"), align: "right", getValue: r => r.fix.need, render: r => n(r.fix.need) },
        { key: "PROJ",    label: t("예상재고 (기간 뒤)", "Projected Stock (End of Period)"), align: "right", getValue: r => Math.max(0, r.projected120d), render: r => n(Math.max(0, r.projected120d)) },
        {
            key: "PROJ_FIX", label: t("예상재고 (보정)", "Projected Stock (Fix)"), align: "right",
            getValue: r => r.fix.end, render: r => n(r.fix.end),
            cellClassName: r => r.fix.none ? "bg-inherit" : upDown(r.fix.end, Math.max(0, r.projected120d)),
        },
        {
            key: "FINAL_PO", label: t("발주량 (1개월)", "Purchase Order Qty (Month 1)"), align: "right",
            getValue: r => r.finalPoQty ?? 0,
            render: r => n(r.finalPoQty),
            cellClassName: r => r.finalPoQty > 0 ? "!bg-[#ffe0e0] text-[#c62828] font-semibold" : "bg-inherit",
        },
        {
            key: "FINAL_PO_FIX", label: t("발주량 (보정)", "Purchase Order Qty (Fix)"), align: "right",
            getValue: r => r.fix.order, render: r => n(r.fix.order),
            cellClassName: r => upDown(r.fix.order, r.finalPoQty),
        },
        { key: "PO_M2", label: t("발주량 (2개월)", "Purchase Order Qty (Month 2)"), align: "right", getValue: r => r.month2, render: r => n(r.month2) },
        { key: "PO_M3", label: t("발주량 (3개월)", "Purchase Order Qty (Month 3)"), align: "right", getValue: r => r.month3, render: r => n(r.month3) },
    );

    const manual = logicMode === "manual" || logicMode === "default_manual";
    columns.push({
        key: "MANUAL_FLAG", label: t("비고", "Note"), align: "left",
        getValue: r => [manual && r.usingManual ? t("매뉴얼", "Manual") : "", r.capLabel].filter(Boolean).join(" · "),
        render: r => [manual && r.usingManual ? `ℹ️ ${t("매뉴얼", "Manual")}` : "", r.capLabel].filter(Boolean).join(" · "),
        cellClassName: r => r.capLabel ? "text-[#e65100] font-semibold" : "bg-inherit",
    });

    return columns;
}

export default function PoTable2({ filters }: { filters: FilterState }) {
    const { t } = useLang();
    const summaryQuery = useSalesSummary(filters.gathDe);
    const poManageQuery = usePoManage(filters.gathDe);
    const forecastMap = useForecastMap();
    const { data: rows, shipRatio84d, trendMedians, trendMediansByWh } = summaryQuery.data ?? EMPTY_SUMMARY;
    const loading = summaryQuery.isPending;
    const error = summaryQuery.error?.message ?? null;

    const arrivals = useMemo(() => {
        const d = poManageQuery.data;
        return d ? buildArrivals(d.intransit, d.plan, baseDateFromGathDe(filters.gathDe)) : null;
    }, [poManageQuery.data, filters.gathDe]);

    // 캐파는 필터와 상관없이 전체 SKU 로 맞춘 뒤, 화면에서만 거른다.
    const plan = useMemo(() => computePoPlan({
        rows, logicMode: filters.logicMode, shipRatio84d, forecastMap, trendMedians, trendMediansByWh,
        baseDate: baseDateFromGathDe(filters.gathDe), capacity: filters.capacity, arrivals, t,
    }), [rows, filters.logicMode, filters.gathDe, filters.capacity, shipRatio84d, forecastMap, trendMedians, trendMediansByWh, arrivals, t]);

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
            {poManageQuery.error && (
                <div className="mb-4 rounded-md bg-[#fff8e1] px-4 py-3 text-sm font-semibold text-[#f57f17]">
                    ⚠️ {t("PO 목록을 못 불러와 보정 칸은 엔진 값 그대로입니다", "Could not load the PO list — fix columns show engine values")}: {poManageQuery.error.message}
                </div>
            )}
            <FactoryCapacity rows={plan.rows} report={plan.report} reportFix={plan.reportFix} capacity={filters.capacity} />
            <DataTable
                columns={columns}
                rows={displayRows}
                rowKey={r => r.sku}
                fileName={t("발주_Table2", "PurchaseOrder_Table2")}
                defaultSort={(a, b) => {
                    if (a.finalPoQty !== b.finalPoQty) return b.finalPoQty - a.finalPoQty;
                    return a.sku.localeCompare(b.sku);
                }}
            />
        </div>
    );
}

/** 공장별 발주 합계 · 캐파 (사이드바 캐파 칸과 같은 값, 1개월에만). 빨강 = 다 줄여도 넘침, 주황 = 줄임. */
function FactoryCapacity({ rows, report, reportFix, capacity }: {
    rows: PoPlanRow[]; report: PoCapReportRow[]; reportFix: PoCapReportRow[]; capacity: FilterState["capacity"];
}) {
    const { t } = useLang();
    const rep = new Map(report.map(r => [r.factory, r]));
    const repFix = new Map(reportFix.map(r => [r.factory, r]));
    const by = new Map<string, number[]>();
    for (const r of rows) {
        const a = by.get(r.factory) ?? [0, 0, 0, 0];
        a[0] += r.finalPoQty; a[1] += r.fix.order; a[2] += r.month2; a[3] += r.month3;
        by.set(r.factory, a);
    }
    const list = [...by.entries()].sort((x, y) => y[1][0] - x[1][0]);
    const total = [0, 1, 2, 3].map(i => list.reduce((s, [, a]) => s + a[i], 0));
    const cls = (r: PoCapReportRow | undefined) => r?.over ? "text-[#c62828] font-semibold" : r && r.got < r.need ? "text-[#e65100] font-semibold" : "";
    const th = "px-3 py-1.5 text-right font-medium text-gray-600 whitespace-nowrap";
    const td = "px-3 py-1.5 text-right tabular-nums";

    return (
        <div className="mb-4">
            <div className="mb-2 text-sm font-semibold text-gray-700">
                🏭 {t("공장별 발주 합계 · 캐파", "Purchase Order by Factory · Capacity")}{" "}
                <span className="font-normal text-gray-500">
                    {t("사이드바 공장 캐파 칸 값을 1개월에 적용 · 넘치면 공장마다 ① 보유 45일 → 23일 ② 추세 ½ ③ 추세 없음 순서로 줄임 · 2·3개월은 줄인 1개월을 이어받음",
                        "Sidebar factory capacity applies to month 1 · if over: ① cover 45 → 23 days ② trend ½ ③ no trend · months 2·3 carry over month 1")}
                </span>
            </div>
            <table className="text-sm border border-gray-200">
                <thead className="bg-gray-50">
                    <tr>
                        <th className={`${th} text-left`}>{t("공장", "Factory")}</th>
                        <th className={th}>{t("캐파", "Capacity")}</th>
                        <th className={th}>{t("캐파 전 발주량", "Qty before Cap")}</th>
                        <th className={th}>{t("발주량 (1개월)", "Month 1")}</th>
                        <th className={th}>{t("발주량 (보정)", "Fix")}</th>
                        <th className={th}>{t("발주량 (2개월)", "Month 2")}</th>
                        <th className={th}>{t("발주량 (3개월)", "Month 3")}</th>
                        <th className={th}>{t("합계 (3개월)", "Total (3 Months)")}</th>
                        <th className={th}>{t("보유 일수", "Cover Days")}</th>
                        <th className={th}>{t("보유 일수 (보정)", "Cover Days (Fix)")}</th>
                    </tr>
                </thead>
                <tbody>
                    {list.map(([f, a]) => {
                        const r = rep.get(f), rf = repFix.get(f), cap = capacity[f]?.[0];
                        return (
                            <tr key={f} className="border-t border-gray-100">
                                <td className="px-3 py-1.5 font-medium">{f}</td>
                                <td className={td}>{cap == null ? "-" : n(cap)}</td>
                                <td className={td}>{n(r ? r.need : a[0])}</td>
                                <td className={`${td} ${cls(r)}`}>{n(a[0])}</td>
                                <td className={`${td} ${cls(rf)}`}>{n(a[1])}</td>
                                <td className={td}>{n(a[2])}</td>
                                <td className={td}>{n(a[3])}</td>
                                <td className={td}>{n(a[0] + a[2] + a[3])}</td>
                                <td className={td}>{r ? poLevelDays(r.level) : 45}</td>
                                <td className={td}>{rf ? poLevelDays(rf.level) : 45}</td>
                            </tr>
                        );
                    })}
                    <tr className="border-t border-gray-300 bg-gray-50 font-semibold">
                        <td className="px-3 py-1.5">{t("합계", "Total")}</td>
                        <td className={td}></td>
                        <td className={td}>{n(list.reduce((s, [f, a]) => s + (rep.get(f)?.need ?? a[0]), 0))}</td>
                        <td className={td}>{n(total[0])}</td>
                        <td className={td}>{n(total[1])}</td>
                        <td className={td}>{n(total[2])}</td>
                        <td className={td}>{n(total[3])}</td>
                        <td className={td}>{n(total[0] + total[2] + total[3])}</td>
                        <td className={td}></td>
                        <td className={td}></td>
                    </tr>
                </tbody>
            </table>
        </div>
    );
}
